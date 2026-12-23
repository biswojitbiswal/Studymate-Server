import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AIExecution, Prisma, Roles } from '@prisma/client';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { AiExecutionContext } from '../application/interfaces/ai-execution-context.interface';
import { AiProviderType } from '../ai.constant';
import { AiResponse } from '../contracts/ai-response.interface';
import { AiProviderException } from '../exceptions/ai-provider.exception';
import { AIUsageLimitService } from './limits/ai-usage-limit.service';
import { isValidUsage, utcDay } from './usage-validation';

@Injectable()
export class AIExecutionService {
  private readonly logger = new Logger(AIExecutionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly limits: AIUsageLimitService,
  ) {}

  // Retry transactions only, never the provider call. MongoDB write conflicts
  // and concurrent first-row creation are expected under parallel requests.
  private async transaction<T>(
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.$transaction(operation);
      } catch (error) {
        const code =
          error instanceof Prisma.PrismaClientKnownRequestError
            ? error.code
            : undefined;
        if (
          attempt >= 3 ||
          ![
            'P2034',
            'P2002',
            'P1001',
            'P1002',
            'P1008',
            'P1017',
            'P2024',
            'P2028',
          ].includes(code ?? '')
        )
          throw error;
        await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1)));
      }
    }
  }

  async find(userId: string, requestId: string) {
    return this.prisma.aIExecution.findUnique({
      where: { userId_requestId: { userId, requestId } },
    });
  }

  async begin(
    context: AiExecutionContext,
    fingerprint: string,
    provider: AiProviderType,
    model: string,
  ) {
    return this.transaction(async (tx) => {
      const existing = await tx.aIExecution.findUnique({
        where: {
          userId_requestId: {
            userId: context.userId,
            requestId: context.requestId,
          },
        },
      });
      if (existing) return { execution: existing, created: false };

      if (context.conversationId) {
        const conversation = await tx.aIConversation.findFirst({
          where: {
            id: context.conversationId,
            userId: context.userId,
            feature: context.feature,
            activeRequestId: context.requestId,
            OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }],
          },
        });
        const message = context.messageId
          ? await tx.aIMessage.findFirst({
              where: {
                id: context.messageId,
                conversationId: context.conversationId,
                requestId: context.requestId,
                role: 'ASSISTANT',
                status: 'PENDING',
              },
            })
          : null;
        if (!conversation || !message)
          throw new ConflictException(
            'The conversation request is no longer active.',
          );
      }

      const policy = await this.limits.findEnabledByRole(context.role, tx);
      const now = new Date();
      const date = utcDay(now);
      const window = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
      const daily = await tx.aiUsageDaily.upsert({
        where: { userId_date: { userId: context.userId, date } },
        create: { userId: context.userId, date },
        update: {},
      });
      const requests =
        daily.requestWindow?.getTime() === window.getTime()
          ? daily.windowRequests
          : 0;
      if (requests >= policy.maxRequestsPerMinute)
        this.quotaError('AI request rate limit reached.');
      // All requests for this user/day write the same document, serializing
      // rate-limit admission across processes as well as quota reservations.
      await tx.aiUsageDaily.update({
        where: { id: daily.id },
        data: {
          requestWindow: window,
          windowRequests: requests + 1,
          totalRequests: { increment: 1 },
        },
      });
      const execution = await tx.aIExecution.create({
        data: {
          userId: context.userId,
          requestId: context.requestId,
          fingerprint,
          feature: context.feature,
          provider,
          model,
          conversationId: context.conversationId,
          messageId: context.messageId,
        },
      });
      return { execution, created: true };
    });
  }

  async reserveAttempt(
    execution: AIExecution,
    role: Roles,
    tokens: number,
    attempt: number,
  ) {
    return this.transaction(async (tx) => {
      const existing = await tx.aiUsageLog.findFirst({
        where: { executionId: execution.id, attempt },
      });
      // A transaction may commit while its acknowledgement is lost. Returning
      // the existing attempt makes reservation retries safe in that case.
      if (existing) return existing;
      const policy = await this.limits.findEnabledByRole(role, tx);
      const date = utcDay();
      const daily = await tx.aiUsageDaily.upsert({
        where: { userId_date: { userId: execution.userId, date } },
        create: { userId: execution.userId, date },
        update: {},
      });
      if (
        daily.totalToken + daily.reservedTokens + tokens >
        policy.dailyTokenLimit
      ) {
        this.quotaError('Insufficient daily AI token quota.');
      }
      await tx.aiUsageDaily.update({
        where: { id: daily.id },
        data: { reservedTokens: { increment: tokens } },
      });
      await tx.aIExecution.update({
        where: { id: execution.id },
        data: { attempts: attempt },
      });
      return tx.aiUsageLog.create({
        data: {
          userId: execution.userId,
          executionId: execution.id,
          feature: execution.feature,
          provider: execution.provider,
          model: execution.model,
          conversationId: execution.conversationId,
          messageId: execution.messageId,
          attempt,
          status: 'PENDING',
          usageKnown: false,
          reservedTokens: tokens,
          quotaDate: date,
        },
      });
    });
  }

  async receive(executionId: string, response: AiResponse) {
    // Stage the result before settlement. Recovery can replay this DB operation
    // after a crash without asking the provider to generate it again.
    await this.transaction((tx) =>
      tx.aIExecution.update({
        where: { id: executionId },
        data: {
          status: 'RECEIVED',
          response: JSON.parse(
            JSON.stringify(response),
          ) as Prisma.InputJsonValue,
        },
      }),
    );
  }

  async settleAttempt(
    logId: string,
    response?: AiResponse,
    error?: unknown,
    reconcile = false,
  ) {
    return this.transaction(async (tx) => {
      const log = await tx.aiUsageLog.findUniqueOrThrow({
        where: { id: logId },
      });
      if (log.status !== 'PENDING' && !(reconcile && log.status === 'UNKNOWN'))
        return;
      const usage = isValidUsage(response?.usage) ? response!.usage : undefined;
      // Explicit client/rate-limit rejections did not generate content. Other
      // failures (including timeouts) may be billable: keep their reservation.
      const rejected =
        error instanceof AiProviderException &&
        [400, 401, 403, 404, 429].includes(error.statusCode ?? 0);
      const known = !!usage || rejected;
      const successful =
        !!response && ['success', 'truncated'].includes(response.outcome);
      const cost = usage
        ? this.estimateCost(log.provider, log.model, usage)
        : undefined;
      await tx.aiUsageLog.update({
        where: { id: log.id },
        data: {
          status: !known ? 'UNKNOWN' : successful ? 'SUCCESS' : 'FAILED',
          usageKnown: known,
          inputToken: usage?.inputTokens ?? 0,
          outputToken: usage?.outputTokens ?? 0,
          thoughtsTokens: usage?.thoughtsTokens ?? 0,
          totalToken: usage?.totalTokens ?? 0,
          reservedTokens: known ? 0 : log.reservedTokens,
          errorCode: response
            ? !usage
              ? 'USAGE_UNAVAILABLE'
              : response.outcome === 'success'
                ? null
                : response.outcome.toUpperCase()
            : error instanceof AiProviderException
              ? error.errorType
              : 'INTERRUPTED',
          estimatedCost: cost ?? null,
        },
      });
      if (known) {
        await tx.aiUsageDaily.update({
          where: { userId_date: { userId: log.userId, date: log.quotaDate! } },
          data: {
            reservedTokens: { decrement: log.reservedTokens },
            inputToken: { increment: usage?.inputTokens ?? 0 },
            outputToken: { increment: usage?.outputTokens ?? 0 },
            thoughtsTokens: { increment: usage?.thoughtsTokens ?? 0 },
            totalToken: { increment: usage?.totalTokens ?? 0 },
            estimatedCost: { increment: cost ?? 0 },
            unpricedRequests: {
              increment: usage && cost === undefined ? 1 : 0,
            },
          },
        });
      }
      if (reconcile && usage && log.executionId) {
        const execution = await tx.aIExecution.findUnique({
          where: { id: log.executionId },
        });
        if (execution?.response && execution.attempts === log.attempt) {
          const saved = execution.response as unknown as AiResponse;
          await tx.aIExecution.update({
            where: { id: execution.id },
            data: {
              status: 'RECEIVED',
              response: JSON.parse(
                JSON.stringify({ ...saved, usage }),
              ) as Prisma.InputJsonValue,
            },
          });
        }
      }
    });
  }

  async finalize(executionId: string): Promise<AiResponse> {
    const execution = await this.prisma.aIExecution.findUniqueOrThrow({
      where: { id: executionId },
    });
    const response = execution.response as unknown as AiResponse;
    if (
      !response ||
      !['RECEIVED', 'COMPLETED', 'FAILED', 'UNKNOWN'].includes(execution.status)
    ) {
      throw new ConflictException(
        'This AI request is still being processed. Retry with the same requestId.',
      );
    }
    const log = await this.prisma.aiUsageLog.findFirst({
      where: { executionId },
      orderBy: { attempt: 'desc' },
    });
    if (!log)
      throw new ServiceUnavailableException(
        'AI accounting record is unavailable.',
      );
    // The saved final response is authoritative usage evidence even if a stale
    // recovery sweep previously marked its attempt UNKNOWN. Settle it once.
    await this.settleAttempt(
      log.id,
      response,
      undefined,
      isValidUsage(response.usage),
    );
    const good = ['success', 'truncated'].includes(response.outcome);
    await this.prisma.aIExecution.update({
      where: { id: executionId },
      data: {
        status: !isValidUsage(response.usage)
          ? 'UNKNOWN'
          : good
            ? 'COMPLETED'
            : 'FAILED',
        failureStatus: !isValidUsage(response.usage)
          ? 502
          : good
            ? null
            : response.outcome === 'blocked'
              ? 422
              : 502,
      },
    });
    return response;
  }

  async fail(executionId: string, status: number, uncertain = false) {
    await this.prisma.aIExecution.updateMany({
      where: { id: executionId, status: 'STARTED' },
      data: {
        status: uncertain ? 'UNKNOWN' : 'FAILED',
        failureStatus: status,
      },
    });
  }

  async getPendingAccounting() {
    return this.prisma.aiUsageLog.findMany({
      where: { status: { in: ['PENDING', 'UNKNOWN'] } },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
  }

  async reconcile(logId: string, usage: NonNullable<AiResponse['usage']>) {
    if (!isValidUsage(usage))
      throw new ConflictException('Invalid token usage totals.');
    const log = await this.prisma.aiUsageLog.findUniqueOrThrow({
      where: { id: logId },
    });
    if (log.status === 'PENDING')
      throw new ConflictException('This attempt is still being processed.');
    if (log.status !== 'UNKNOWN') return { reconciled: true };
    const execution = log.executionId
      ? await this.prisma.aIExecution.findUnique({
          where: { id: log.executionId },
        })
      : null;
    const response =
      execution && execution.attempts === log.attempt
        ? (execution.response as unknown as AiResponse | undefined)
        : undefined;
    const reconciled = {
      content: '',
      provider: log.provider as AiProviderType,
      model: log.model,
      outcome: 'empty' as const,
      ...response,
      usage,
    };
    await this.settleAttempt(logId, reconciled, undefined, true);
    if (execution && response) {
      await this.finalize(execution.id);
    }
    return { reconciled: true };
  }

  private quotaError(message: string): never {
    throw new HttpException(message, HttpStatus.TOO_MANY_REQUESTS);
  }

  private estimateCost(
    provider: string,
    model: string,
    usage: NonNullable<AiResponse['usage']>,
  ): number | undefined {
    // USD per million tokens; never present an unconfigured price as $0.
    try {
      const price = JSON.parse(process.env.AI_MODEL_PRICING_JSON ?? '{}')[
        `${provider}:${model}`
      ];
      if (
        !price ||
        ![price.input, price.output].every(
          (value) => Number.isFinite(value) && value >= 0,
        )
      )
        return;
      const cost =
        (usage.inputTokens * price.input +
          (usage.outputTokens + usage.thoughtsTokens) * price.output) /
        1_000_000;
      return Number.isFinite(cost) ? cost : undefined;
    } catch {
      return;
    }
  }

  @Cron('*/1 * * * *')
  async recoverPendingAccounting() {
    // Bounded and safe when several application instances run this job.
    const pending = await this.prisma.aIExecution.findMany({
      where: {
        OR: [
          { status: 'RECEIVED' },
          {
            status: 'STARTED',
            updatedAt: { lt: new Date(Date.now() - 5 * 60_000) },
          },
        ],
      },
      take: 100,
      orderBy: { updatedAt: 'asc' },
    });
    for (const execution of pending) {
      try {
        if (execution.status === 'RECEIVED') {
          await this.finalize(execution.id);
        } else {
          await this.transaction(async (tx) => {
            const claimed = await tx.aIExecution.updateMany({
              where: {
                id: execution.id,
                status: 'STARTED',
                updatedAt: execution.updatedAt,
              },
              data: { status: 'UNKNOWN', failureStatus: 503 },
            });
            if (!claimed.count) return;
            await tx.aiUsageLog.updateMany({
              where: { executionId: execution.id, status: 'PENDING' },
              data: {
                status: 'UNKNOWN',
                usageKnown: false,
                errorCode: 'INTERRUPTED',
              },
            });
          });
        }
      } catch {
        this.logger.error(
          `AI accounting recovery failed for execution ${execution.id}`,
        );
      }
    }
    // Also cover a DB failure while recording a failed attempt, after the
    // parent request has already been marked FAILED.
    await this.prisma.aiUsageLog.updateMany({
      where: {
        status: 'PENDING',
        createdAt: { lt: new Date(Date.now() - 5 * 60_000) },
        execution: { is: { status: { in: ['FAILED', 'UNKNOWN'] } } },
      },
      data: { status: 'UNKNOWN', usageKnown: false, errorCode: 'INTERRUPTED' },
    });
  }
}
