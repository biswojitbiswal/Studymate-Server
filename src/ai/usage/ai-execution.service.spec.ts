import { Prisma } from '@prisma/client';
import { AIExecutionService } from './ai-execution.service';
import { AiProviderException } from '../exceptions/ai-provider.exception';
import { AiResponse } from '../contracts/ai-response.interface';

// An isolated transactional fixture verifies accounting rules and rollback.
// Real MongoDB conflict handling is separately tested by injecting P2034.
function fixture() {
  let state: any = { daily: null, executions: [], logs: [] };
  let queue = Promise.resolve();
  let failDailyUpdate = false;
  const apply = (row: any, data: any) => {
    for (const [key, value] of Object.entries(data)) {
      if (value && typeof value === 'object' && !(value instanceof Date)) {
        if ('increment' in value) {
          row[key] = (row[key] ?? 0) + (value as any).increment;
          continue;
        }
        if ('decrement' in value) {
          row[key] = (row[key] ?? 0) - (value as any).decrement;
          continue;
        }
      }
      row[key] = value;
    }
    return row;
  };
  const prisma: any = {
    aiUsageDaily: {
      upsert: jest.fn(
        async ({ create }) =>
          (state.daily ??= {
            id: 'daily',
            totalToken: 0,
            reservedTokens: 0,
            inputToken: 0,
            outputToken: 0,
            thoughtsTokens: 0,
            totalRequests: 0,
            estimatedCost: 0,
            unpricedRequests: 0,
            requestWindow: null,
            windowRequests: 0,
            ...create,
          }),
      ),
      update: jest.fn(async ({ data }) => {
        if (failDailyUpdate) throw new Error('Daily write failed');
        return apply(state.daily, data);
      }),
    },
    aIExecution: {
      findUnique: jest.fn(
        async ({ where }) =>
          state.executions.find((item: any) =>
            where.id
              ? item.id === where.id
              : item.userId === where.userId_requestId.userId &&
                item.requestId === where.userId_requestId.requestId,
          ) ?? null,
      ),
      findUniqueOrThrow: jest.fn(async ({ where }) => {
        const item = state.executions.find((item: any) => item.id === where.id);
        if (!item) throw new Error('Not found');
        return structuredClone(item);
      }),
      create: jest.fn(async ({ data }) => {
        const row = {
          id: `exec-${state.executions.length}`,
          status: 'STARTED',
          attempts: 0,
          ...data,
        };
        state.executions.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }) =>
        apply(
          state.executions.find((item: any) => item.id === where.id),
          data,
        ),
      ),
      findMany: jest.fn().mockResolvedValue([]),
    },
    aiUsageLog: {
      create: jest.fn(async ({ data }) => {
        const row = { id: `log-${state.logs.length}`, ...data };
        state.logs.push(row);
        return row;
      }),
      findUniqueOrThrow: jest.fn(async ({ where }) =>
        structuredClone(state.logs.find((item: any) => item.id === where.id)),
      ),
      update: jest.fn(async ({ where, data }) =>
        apply(
          state.logs.find((item: any) => item.id === where.id),
          data,
        ),
      ),
      findFirst: jest.fn(async ({ where }) =>
        state.logs
          .filter(
            (item: any) =>
              item.executionId === where.executionId &&
              (where.attempt === undefined || item.attempt === where.attempt),
          )
          .at(-1),
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  prisma.$transaction = jest.fn((operation) => {
    const result = queue.then(async () => {
      const snapshot = structuredClone(state);
      try {
        return await operation(prisma);
      } catch (error) {
        state = snapshot;
        throw error;
      }
    });
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  });
  const policy = { dailyTokenLimit: 1000, maxRequestsPerMinute: 2 };
  const limits: any = { findEnabledByRole: jest.fn(async () => policy) };
  return {
    prisma,
    limits,
    policy,
    state: () => state,
    failWrites: () => {
      failDailyUpdate = true;
    },
  };
}

const context = {
  userId: 'student',
  role: 'STUDENT' as const,
  feature: 'STUDY_ASSISTANT' as const,
  requestId: 'request-1',
};
const response: AiResponse = {
  content: 'Answer',
  provider: 'gemini',
  model: 'test',
  outcome: 'success',
  usage: {
    inputTokens: 100,
    outputTokens: 150,
    thoughtsTokens: 50,
    totalTokens: 300,
  },
};

describe('AIExecutionService accounting', () => {
  let store: ReturnType<typeof fixture>;
  let service: AIExecutionService;
  beforeEach(() => {
    store = fixture();
    service = new AIExecutionService(store.prisma, store.limits);
    delete process.env.AI_MODEL_PRICING_JSON;
  });
  const begin = () => service.begin(context, 'hash', 'gemini', 'test');

  it('admits a duplicate once and does not spend another rate-limit slot', async () => {
    const results = await Promise.all([begin(), begin()]);
    expect(results.map((result) => result.created)).toEqual([true, false]);
    expect(store.state().daily.totalRequests).toBe(1);
  });

  it('enforces policy requests per minute atomically', async () => {
    await begin();
    await service.begin(
      { ...context, requestId: 'request-2' },
      'hash',
      'gemini',
      'test',
    );
    await expect(
      service.begin(
        { ...context, requestId: 'request-3' },
        'hash',
        'gemini',
        'test',
      ),
    ).rejects.toMatchObject({ status: 429 });
    expect(store.state().daily.totalRequests).toBe(2);
    expect(store.state().executions).toHaveLength(2);
  });

  it('does not reserve twice after a transaction committed but its acknowledgement was lost', async () => {
    const { execution } = await begin();
    const transact = store.prisma.$transaction.getMockImplementation();
    store.prisma.$transaction.mockImplementationOnce(async (operation) => {
      await transact(operation);
      throw new Prisma.PrismaClientKnownRequestError('Connection lost', {
        code: 'P1001',
        clientVersion: '6',
      });
    });
    await service.reserveAttempt(execution, 'STUDENT', 600, 1);
    expect(store.state().daily.reservedTokens).toBe(600);
    expect(store.state().logs).toHaveLength(1);
  });

  it('allows only one of two concurrent reservations exceeding remaining quota', async () => {
    const { execution } = await begin();
    const results = await Promise.allSettled([
      service.reserveAttempt(execution, 'STUDENT', 600, 1),
      service.reserveAttempt(execution, 'STUDENT', 600, 2),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(store.state().daily.reservedTokens).toBe(600);
    expect(store.state().logs).toHaveLength(1);
  });

  it('settles actual usage exactly once, releases the balance, and records unpriced cost', async () => {
    const { execution } = await begin();
    const log = await service.reserveAttempt(execution, 'STUDENT', 600, 1);
    await Promise.all([
      service.settleAttempt(log.id, response),
      service.settleAttempt(log.id, response),
    ]);
    expect(store.state().daily).toMatchObject({
      totalToken: 300,
      reservedTokens: 0,
      inputToken: 100,
      outputToken: 150,
      thoughtsTokens: 50,
      unpricedRequests: 1,
    });
    expect(store.state().logs[0]).toMatchObject({
      status: 'SUCCESS',
      usageKnown: true,
    });
  });

  it('preserves an unknown billable attempt reservation instead of charging zero', async () => {
    const { execution } = await begin();
    const log = await service.reserveAttempt(execution, 'STUDENT', 600, 1);
    await service.settleAttempt(
      log.id,
      undefined,
      new AiProviderException('Timed out', 'gemini', 504, true),
    );
    expect(store.state().daily).toMatchObject({
      totalToken: 0,
      reservedTokens: 600,
    });
    expect(store.state().logs[0]).toMatchObject({
      status: 'UNKNOWN',
      usageKnown: false,
    });
    await expect(
      service.reserveAttempt(execution, 'STUDENT', 600, 2),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('releases quota for a known provider rejection', async () => {
    const { execution } = await begin();
    const log = await service.reserveAttempt(execution, 'STUDENT', 600, 1);
    await service.settleAttempt(
      log.id,
      undefined,
      new AiProviderException('Rate limit', 'gemini', 429),
    );
    expect(store.state().daily.reservedTokens).toBe(0);
    expect(store.state().logs[0]).toMatchObject({
      status: 'FAILED',
      usageKnown: true,
    });
  });

  it('reconciles unknown usage once and leaves a later successful response intact', async () => {
    const { execution } = await begin();
    const first = await service.reserveAttempt(execution, 'STUDENT', 400, 1);
    await service.settleAttempt(
      first.id,
      undefined,
      new AiProviderException('Timeout', 'gemini', 504),
    );
    const final = await service.reserveAttempt(execution, 'STUDENT', 400, 2);
    await service.receive(execution.id, response);
    await service.finalize(execution.id);
    await service.reconcile(first.id, {
      inputTokens: 10,
      outputTokens: 0,
      thoughtsTokens: 0,
      totalTokens: 10,
    });
    await service.reconcile(first.id, {
      inputTokens: 10,
      outputTokens: 0,
      thoughtsTokens: 0,
      totalTokens: 10,
    });
    expect(store.state().daily).toMatchObject({
      totalToken: 310,
      reservedTokens: 0,
    });
    expect(store.state().executions[0].response).toEqual(response);
    expect(
      store.state().logs.find((log) => log.id === final.id).totalToken,
    ).toBe(300);
  });

  it('repairs missing final-response usage without generating or double-counting', async () => {
    const { execution } = await begin();
    const log = await service.reserveAttempt(execution, 'STUDENT', 600, 1);
    await service.receive(execution.id, { ...response, usage: undefined });
    await service.finalize(execution.id);
    expect(store.state().logs[0].status).toBe('UNKNOWN');
    await service.reconcile(log.id, response.usage!);
    expect(store.state().executions[0]).toMatchObject({
      status: 'COMPLETED',
      response,
    });
    expect(store.state().daily).toMatchObject({
      totalToken: 300,
      reservedTokens: 0,
    });
  });

  it('rolls back the log and daily writes together on failure', async () => {
    const { execution } = await begin();
    const log = await service.reserveAttempt(execution, 'STUDENT', 600, 1);
    store.failWrites();
    await expect(service.settleAttempt(log.id, response)).rejects.toThrow(
      'Daily write failed',
    );
    expect(store.state().logs[0].status).toBe('PENDING');
    expect(store.state().daily).toMatchObject({
      totalToken: 0,
      reservedTokens: 600,
    });
  });

  it('recovers a staged provider response without another generation', async () => {
    const { execution } = await begin();
    await service.reserveAttempt(execution, 'STUDENT', 600, 1);
    await service.receive(execution.id, response);
    store.prisma.aIExecution.findMany.mockResolvedValue([
      store.state().executions[0],
    ]);
    await service.recoverPendingAccounting();
    expect(store.state().executions[0].status).toBe('COMPLETED');
    expect(store.state().daily.totalToken).toBe(300);
    await service.finalize(execution.id);
    expect(store.state().daily.totalToken).toBe(300);
  });

  it('settles into the reservation day across UTC midnight', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-12-12T23:59:59Z'));
      const { execution } = await begin();
      const log = await service.reserveAttempt(execution, 'STUDENT', 600, 1);
      jest.setSystemTime(new Date('2026-12-13T00:00:01Z'));
      await service.settleAttempt(log.id, response);
      expect(store.prisma.aiUsageDaily.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: {
            userId_date: {
              userId: 'student',
              date: new Date('2026-12-12T00:00:00Z'),
            },
          },
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it.each(['success', 'blocked'] as const)(
    'recovers known saved usage after the final attempt became UNKNOWN (%s)',
    async (outcome) => {
      const { execution } = await begin();
      await service.reserveAttempt(execution, 'STUDENT', 600, 1);
      const saved = {
        ...response,
        outcome,
        content: outcome === 'blocked' ? '' : response.content,
      };
      await service.receive(execution.id, saved);
      // Simulate the stale-attempt sweep after prolonged settlement failures.
      store.state().logs[0].status = 'UNKNOWN';
      await service.finalize(execution.id);
      await service.finalize(execution.id);
      expect(store.state().daily).toMatchObject({
        totalToken: 300,
        reservedTokens: 0,
      });
      expect(store.state().logs[0]).toMatchObject({
        usageKnown: true,
        status: outcome === 'blocked' ? 'FAILED' : 'SUCCESS',
      });
      expect(store.state().executions[0].status).toBe(
        outcome === 'blocked' ? 'FAILED' : 'COMPLETED',
      );
    },
  );

  it('retries database write conflicts without repeating external work', async () => {
    store.prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Conflict', {
        code: 'P2034',
        clientVersion: '6',
      }),
    );
    await begin();
    expect(store.prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(store.state().executions).toHaveLength(1);
  });

  it('calculates configured per-model costs including thinking tokens', async () => {
    process.env.AI_MODEL_PRICING_JSON = JSON.stringify({
      'gemini:test': { input: 1, output: 2 },
    });
    const { execution } = await begin();
    const log = await service.reserveAttempt(execution, 'STUDENT', 600, 1);
    await service.settleAttempt(log.id, response);
    expect(store.state().daily.estimatedCost).toBeCloseTo(0.0005);
    expect(store.state().daily.unpricedRequests).toBe(0);
    delete process.env.AI_MODEL_PRICING_JSON;
  });
});
