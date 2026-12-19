import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AiService } from './ai.service';
import { AiRetryService } from './ai-retry.service';
import { AiProviderException } from '../exceptions/ai-provider.exception';
import { AiResponse } from '../contracts/ai-response.interface';
import { AiExecutionContext } from './interfaces/ai-execution-context.interface';
import { createHash } from 'node:crypto';

const response: AiResponse = {
  content: 'A quadratic equation has degree two.',
  provider: 'gemini',
  model: 'test',
  outcome: 'success',
  usage: {
    inputTokens: 20,
    outputTokens: 30,
    thoughtsTokens: 10,
    totalTokens: 60,
  },
};
const context: AiExecutionContext = {
  userId: 'student',
  role: 'STUDENT',
  feature: 'STUDY_ASSISTANT',
  requestId: 'test-id',
};
const request = {
  messages: [{ role: 'user' as const, content: 'Explain quadratics' }],
  systemInstruction: 'Teach patiently',
  maxOutputTokens: 1000,
};

describe('AiService lifecycle', () => {
  let service: AiService;
  let provider: any;
  let usage: any;
  let executions: any;
  let retry: AiRetryService;
  beforeEach(() => {
    provider = {
      provider: 'gemini',
      model: 'test',
      countTokens: jest.fn().mockResolvedValue(20),
      generateText: jest.fn().mockResolvedValue(response),
    };
    usage = {
      getPolicy: jest.fn().mockResolvedValue({
        maxInputCharacters: 10000,
        maxInputTokens: 1000,
        maxOutputTokens: 500,
      }),
      checkUsage: jest.fn().mockResolvedValue({ allowed: true }),
    };
    executions = {
      find: jest.fn().mockResolvedValue(null),
      begin: jest
        .fn()
        .mockResolvedValue({ created: true, execution: { id: 'execution' } }),
      reserveAttempt: jest.fn().mockResolvedValue({ id: 'log' }),
      settleAttempt: jest.fn().mockResolvedValue(undefined),
      receive: jest.fn().mockResolvedValue(undefined),
      finalize: jest.fn().mockResolvedValue(response),
      fail: jest.fn().mockResolvedValue(undefined),
    };
    retry = new AiRetryService();
    jest.spyOn(retry as any, 'wait').mockResolvedValue(undefined);
    service = new AiService(provider, retry, usage, executions);
  });
  afterEach(() => jest.restoreAllMocks());

  it('caps output, checks the full budget, reserves before generation, then persists once', async () => {
    const result = await service.generateText(request, context);
    expect(result.requestId).toBe('test-id');
    expect(usage.checkUsage).toHaveBeenCalledWith('student', 'STUDENT', 520);
    expect(provider.generateText).toHaveBeenCalledWith({
      ...request,
      maxOutputTokens: 500,
    });
    expect(executions.reserveAttempt.mock.invocationCallOrder[0]).toBeLessThan(
      provider.generateText.mock.invocationCallOrder[0],
    );
    expect(executions.receive).toHaveBeenCalledTimes(1);
    expect(executions.finalize).toHaveBeenCalledTimes(1);
  });

  it('does not call the provider when role access is disabled', async () => {
    usage.getPolicy.mockRejectedValue(new ForbiddenException());
    await expect(service.generateText(request, context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(provider.countTokens).not.toHaveBeenCalled();
    expect(provider.generateText).not.toHaveBeenCalled();
  });

  it('rejects oversized input before token counting', async () => {
    usage.getPolicy.mockResolvedValue({ maxInputCharacters: 1 });
    await expect(service.generateText(request, context)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(provider.countTokens).not.toHaveBeenCalled();
  });

  it('rejects input-token overflow before generating', async () => {
    provider.countTokens.mockResolvedValue(1001);
    await expect(service.generateText(request, context)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(provider.generateText).not.toHaveBeenCalled();
  });

  it('rejects exhausted quota before generation', async () => {
    usage.checkUsage.mockRejectedValue(
      new HttpException('Quota exhausted', 429),
    );
    await expect(service.generateText(request, context)).rejects.toMatchObject({
      status: 429,
    });
    expect(provider.countTokens).not.toHaveBeenCalled();
    expect(provider.generateText).not.toHaveBeenCalled();
  });

  it('does not generate when an atomic reservation fails', async () => {
    executions.reserveAttempt.mockRejectedValue(
      new HttpException('Quota exhausted', 429),
    );
    await expect(service.generateText(request, context)).rejects.toMatchObject({
      status: 429,
    });
    expect(provider.generateText).not.toHaveBeenCalled();
  });

  it('accounts for each failed attempt and reserves again before retrying', async () => {
    const error = new AiProviderException(
      'Unavailable',
      'gemini',
      503,
      true,
      undefined,
      'SERVICE_UNAVAILABLE',
    );
    provider.generateText
      .mockRejectedValueOnce(error)
      .mockRejectedValueOnce(error)
      .mockResolvedValue(response);
    await service.generateText(request, context);
    expect(provider.generateText).toHaveBeenCalledTimes(3);
    expect(executions.reserveAttempt).toHaveBeenCalledTimes(3);
    expect(executions.settleAttempt).toHaveBeenCalledTimes(2);
    expect(executions.receive).toHaveBeenCalledTimes(1);
  });

  it('stops after exhausting provider retries and records the failure', async () => {
    provider.generateText.mockRejectedValue(
      new AiProviderException('Unavailable', 'gemini', 503, true),
    );
    await expect(service.generateText(request, context)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(provider.generateText).toHaveBeenCalledTimes(3);
    expect(executions.fail).toHaveBeenCalledWith('execution', 503);
  });

  it('does not retry generation when recording a failed attempt fails', async () => {
    provider.generateText.mockRejectedValue(
      new AiProviderException('Unavailable', 'gemini', 503, true),
    );
    executions.settleAttempt.mockRejectedValue(
      new Error('Database unavailable'),
    );
    await expect(service.generateText(request, context)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(provider.generateText).toHaveBeenCalledTimes(1);
  });

  it.each(['receive', 'finalize'])(
    'does not retry generation when %s fails',
    async (method) => {
      executions[method].mockRejectedValue(new Error('Database unavailable'));
      await expect(
        service.generateText(request, context),
      ).rejects.toMatchObject({ status: 503 });
      expect(provider.generateText).toHaveBeenCalledTimes(1);
    },
  );

  it('records missing usage before rejecting the result', async () => {
    const missingUsage = { ...response, usage: undefined };
    provider.generateText.mockResolvedValue(missingUsage);
    executions.finalize.mockResolvedValue(missingUsage);
    await expect(service.generateText(request, context)).rejects.toMatchObject({
      status: 502,
    });
    expect(executions.receive).toHaveBeenCalledWith('execution', missingUsage);
    expect(provider.generateText).toHaveBeenCalledTimes(1);
  });

  it.each(['empty', 'blocked'])(
    'accounts for a %s response without retrying',
    async (outcome) => {
      const failed = { ...response, content: '', outcome };
      provider.generateText.mockResolvedValue(failed);
      executions.finalize.mockResolvedValue(failed);
      await expect(
        service.generateText(request, context),
      ).rejects.toBeInstanceOf(HttpException);
      expect(executions.finalize).toHaveBeenCalledTimes(1);
      expect(provider.generateText).toHaveBeenCalledTimes(1);
    },
  );

  it('replays a completed duplicate without another token count or generation', async () => {
    let fingerprint: string;
    executions.begin.mockImplementation(async (_context, hash) => {
      fingerprint = hash;
      return { created: true, execution: { id: 'execution' } };
    });
    await service.generateText(request, context);
    executions.find.mockResolvedValue({
      id: 'execution',
      fingerprint: fingerprint!,
      response,
      status: 'COMPLETED',
    });
    await expect(service.generateText(request, context)).resolves.toMatchObject(
      { content: response.content },
    );
    expect(provider.generateText).toHaveBeenCalledTimes(1);
    expect(provider.countTokens).toHaveBeenCalledTimes(1);
  });

  it('rejects requestId reuse with different input', async () => {
    executions.find.mockResolvedValue({ fingerprint: 'other' });
    await expect(service.generateText(request, context)).rejects.toMatchObject({
      status: 409,
    });
    expect(provider.generateText).not.toHaveBeenCalled();
  });

  it('trims old whole exchanges to the character budget without changing the current question', async () => {
    usage.getPolicy.mockResolvedValue({
      maxInputCharacters: 50,
      maxInputTokens: 1000,
      maxOutputTokens: 500,
    });
    const current = { role: 'user' as const, content: 'Current question' };
    const input = {
      ...request,
      messages: [
        { role: 'user' as const, content: 'x'.repeat(100) },
        { role: 'assistant' as const, content: 'y'.repeat(100) },
        current,
      ],
    };
    await service.generateText(input, { ...context, trimHistory: true });
    expect(provider.generateText.mock.calls[0][0].messages).toEqual([current]);
    expect(input.messages).toHaveLength(3);
  });

  it('recounts after trimming history to the input-token budget', async () => {
    provider.countTokens.mockResolvedValueOnce(2000).mockResolvedValueOnce(20);
    const input = {
      ...request,
      messages: [
        { role: 'user' as const, content: 'Old question' },
        { role: 'assistant' as const, content: 'Old answer' },
        request.messages[0],
      ],
    };
    await service.generateText(input, { ...context, trimHistory: true });
    expect(provider.countTokens).toHaveBeenCalledTimes(2);
    expect(provider.generateText.mock.calls[0][0].messages).toEqual(
      request.messages,
    );
    expect(usage.checkUsage).toHaveBeenLastCalledWith(
      'student',
      'STUDENT',
      520,
    );
  });

  it('trims history to remaining quota while preserving the current question', async () => {
    usage.checkUsage.mockResolvedValue({ allowed: true, remaining: 550 });
    provider.countTokens.mockResolvedValueOnce(100).mockResolvedValueOnce(20);
    const input = {
      ...request,
      messages: [
        { role: 'user' as const, content: 'Old question' },
        { role: 'assistant' as const, content: 'Old answer' },
        request.messages[0],
      ],
    };
    await service.generateText(input, { ...context, trimHistory: true });
    expect(provider.generateText.mock.calls[0][0].messages).toEqual(
      request.messages,
    );
  });

  it('still rejects an oversized current question after trimming all older history', async () => {
    provider.countTokens.mockResolvedValue(2000);
    const input = {
      ...request,
      messages: [
        { role: 'user' as const, content: 'Old question' },
        { role: 'assistant' as const, content: 'Old answer' },
        request.messages[0],
      ],
    };
    await expect(
      service.generateText(input, { ...context, trimHistory: true }),
    ).rejects.toMatchObject({ status: 400 });
    expect(provider.generateText).not.toHaveBeenCalled();
  });

  it('replays an existing key created by the previous full-prompt fingerprint', async () => {
    const legacy = createHash('sha256')
      .update(
        JSON.stringify({
          request,
          role: context.role,
          feature: context.feature,
        }),
      )
      .digest('hex');
    executions.find.mockResolvedValue({
      id: 'execution',
      fingerprint: legacy,
      response,
      status: 'COMPLETED',
    });
    await expect(
      service.generateText(request, {
        ...context,
        idempotencyInput: 'Explain quadratics',
      }),
    ).resolves.toMatchObject({ content: response.content });
    expect(provider.generateText).not.toHaveBeenCalled();
    expect(provider.countTokens).not.toHaveBeenCalled();
  });

  it('replays the same original question after profile or server prompt changes, but rejects a different question', async () => {
    const stableContext = {
      ...context,
      idempotencyInput: 'Explain quadratics',
    };
    let fingerprint: string;
    executions.begin.mockImplementation(async (_context, hash) => {
      fingerprint = hash;
      return { created: true, execution: { id: 'execution' } };
    });
    await service.generateText(request, stableContext);
    executions.find.mockResolvedValue({
      id: 'execution',
      fingerprint: fingerprint!,
      response,
      status: 'COMPLETED',
    });
    // The enriched prompt is rebuilt from the latest server-side profile.
    const updated = {
      ...request,
      systemInstruction: 'Updated teaching instructions',
      messages: [
        {
          role: 'user' as const,
          content: 'Updated profile. Explain quadratics',
        },
      ],
    };
    await expect(
      service.generateText(updated, stableContext),
    ).resolves.toMatchObject({ content: response.content });
    await expect(
      service.generateText(updated, {
        ...stableContext,
        idempotencyInput: 'A different question',
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(provider.generateText).toHaveBeenCalledTimes(1);
    expect(provider.countTokens).toHaveBeenCalledTimes(1);
  });
});
