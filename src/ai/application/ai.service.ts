import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { AI_PROVIDER } from '../ai.constant';
import { AiProvider } from '../contracts/ai-provider.interface';
import { AiRequest } from '../contracts/ai-request.interface';
import { AiResponse } from '../contracts/ai-response.interface';
import { AiProviderException } from '../exceptions/ai-provider.exception';
import { AIUsageService } from '../usage/ai-usage.service';
import { AIExecutionService } from '../usage/ai-execution.service';
import { isValidUsage } from '../usage/usage-validation';
import { AiRetryService } from './ai-retry.service';
import { AiExecutionContext } from './interfaces/ai-execution-context.interface';

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  constructor(
    @Inject(AI_PROVIDER) private readonly provider: AiProvider,
    private readonly retry: AiRetryService,
    private readonly usage: AIUsageService,
    private readonly executions: AIExecutionService,
  ) {}

  async generateText(
    request: AiRequest,
    context: AiExecutionContext,
    onDelta?: (text: string) => void,
  ): Promise<AiResponse & { requestId: string }> {
    if (onDelta && !this.provider.generateTextStream)
      throw new ServiceUnavailableException(
        'Streaming is unavailable for this provider.',
      );
    const policy = await this.usage.getPolicy(context.role);
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          request: context.idempotencyInput ?? request,
          role: context.role,
          feature: context.feature,
          ...(context.conversationId
            ? { conversationId: context.conversationId }
            : {}),
        }),
      )
      .digest('hex');
    // Keep keys produced by the earlier full-prompt hash replayable when their
    // original enriched input is unchanged. New keys use stable feature input.
    const legacyFingerprint =
      context.idempotencyInput === undefined || context.conversationId
        ? fingerprint
        : createHash('sha256')
            .update(
              JSON.stringify({
                request,
                role: context.role,
                feature: context.feature,
              }),
            )
            .digest('hex');
    const existing = await this.executions.find(
      context.userId,
      context.requestId,
    );
    // Replaying a completed request does not consume the current input/output
    // allowance, which may have changed since the original request.
    if (existing)
      return this.replay(
        existing,
        fingerprint,
        context.requestId,
        legacyFingerprint,
      );
    let workingMessages = [...request.messages];
    const dropOldestHistory = () => {
      if (
        !context.trimHistory ||
        workingMessages.length < 3 ||
        workingMessages[0].role !== 'user' ||
        workingMessages[1].role !== 'assistant'
      )
        return false;
      // Drop whole turns, roughly half at a time, so counting a long history
      // does not require one external count request for every old message.
      const turns = Math.max(1, Math.floor((workingMessages.length - 1) / 4));
      workingMessages = workingMessages.slice(turns * 2);
      return true;
    };
    const countCharacters = () =>
      workingMessages.reduce(
        (sum, message) => sum + message.content.length,
        0,
      ) + (request.systemInstruction?.length ?? 0);
    let characters = countCharacters();
    if (
      !request.messages.length ||
      request.messages.some((message) => !message.content.trim())
    ) {
      throw new BadRequestException('AI messages must not be empty.');
    }
    while (characters > policy.maxInputCharacters && dropOldestHistory())
      characters = countCharacters();
    if (characters > policy.maxInputCharacters) {
      throw new BadRequestException(
        'AI input exceeds the character limit for your role.',
      );
    }
    const requestedOutput = request.maxOutputTokens ?? policy.maxOutputTokens;
    if (!Number.isSafeInteger(requestedOutput) || requestedOutput < 1) {
      throw new BadRequestException('Invalid maximum output token count.');
    }
    const boundedRequest = {
      ...request,
      messages: workingMessages,
      maxOutputTokens: Math.min(requestedOutput, policy.maxOutputTokens),
    };
    // Reject exhausted quotas before asking the provider to count input.
    // This is a lower bound; the exact input count is checked below.
    const quota = await this.usage.checkUsage(
      context.userId,
      context.role,
      boundedRequest.maxOutputTokens + 1,
    );
    let inputTokens: number;
    const inputBudget = Number.isFinite(quota.remaining)
      ? Math.min(
          policy.maxInputTokens,
          quota.remaining - boundedRequest.maxOutputTokens,
        )
      : policy.maxInputTokens;
    while (true) {
      try {
        inputTokens = await this.retry.execute(() =>
          this.provider.countTokens(boundedRequest),
        );
      } catch (error) {
        throw this.mapError(error);
      }
      if (!Number.isSafeInteger(inputTokens) || inputTokens < 1) {
        throw new BadGatewayException(
          'AI provider returned an invalid token count.',
        );
      }
      if (inputTokens <= inputBudget || !dropOldestHistory()) break;
      boundedRequest.messages = workingMessages;
    }
    if (inputTokens > policy.maxInputTokens) {
      throw new BadRequestException(
        'AI input exceeds the token limit for your role.',
      );
    }
    // The generation allowance includes thinking; do not add it a second time.
    const estimatedTokens = inputTokens + boundedRequest.maxOutputTokens;
    await this.usage.checkUsage(context.userId, context.role, estimatedTokens);
    const { execution, created } = await this.executions.begin(
      context,
      fingerprint,
      this.provider.provider,
      this.provider.model,
    );
    if (!created)
      return this.replay(
        execution,
        fingerprint,
        context.requestId,
        legacyFingerprint,
      );

    let logId: string | undefined;
    let response: AiResponse;
    try {
      if (onDelta) {
        const log = await this.executions.reserveAttempt(
          execution,
          context.role,
          estimatedTokens,
          1,
        );
        logId = log.id;
        try {
          response = await this.provider.generateTextStream!(
            boundedRequest,
            onDelta,
          );
        } catch (error) {
          await this.executions.settleAttempt(logId!, undefined, error);
          throw error;
        }
      } else
        response = await this.retry.execute(
          () => this.provider.generateText(boundedRequest),
          {
            beforeAttempt: async (attempt) => {
              const log = await this.executions.reserveAttempt(
                execution,
                context.role,
                estimatedTokens,
                attempt,
              );
              logId = log.id;
            },
            onFailure: async (error) => {
              await this.executions.settleAttempt(logId!, undefined, error);
            },
          },
        );
    } catch (error) {
      const mapped = this.mapError(error);
      try {
        const status =
          mapped instanceof HttpException ? mapped.getStatus() : 503;
        if (onDelta) {
          const rejected =
            error instanceof AiProviderException &&
            [400, 401, 403, 404, 429].includes(error.statusCode ?? 0);
          await this.executions.fail(
            execution.id,
            status,
            !!logId && !rejected,
          );
        } else await this.executions.fail(execution.id, status);
      } catch {
        this.logger.error(
          `Could not persist failure for AI execution ${execution.id}`,
        );
      }
      throw mapped;
    }

    // Persistence errors here never re-enter the generation retry loop. A
    // pending reservation stays in place if the database becomes unavailable.
    try {
      await this.executions.receive(execution.id, response);
      response = await this.executions.finalize(execution.id);
    } catch {
      this.logger.error(`AI accounting pending for execution ${execution.id}`);
      throw new ServiceUnavailableException({
        message:
          'AI accounting is pending. Retry with the same requestId; do not submit a new request.',
        requestId: context.requestId,
      });
    }
    return { ...this.validateResult(response), requestId: context.requestId };
  }

  private async replay(
    execution: NonNullable<Awaited<ReturnType<AIExecutionService['find']>>>,
    fingerprint: string,
    requestId: string,
    legacyFingerprint?: string,
  ) {
    if (
      execution.fingerprint !== fingerprint &&
      execution.fingerprint !== legacyFingerprint
    ) {
      throw new ConflictException(
        'This requestId was already used for a different AI request.',
      );
    }
    if (execution.response) {
      const response = await this.executions.finalize(execution.id);
      return { ...this.validateResult(response), requestId };
    }
    if (['FAILED', 'UNKNOWN'].includes(execution.status)) {
      throw new HttpException(
        {
          message: 'This AI request failed. Its outcome was recorded.',
          requestId,
        },
        execution.failureStatus ?? 503,
      );
    }
    throw new ConflictException({
      message:
        'This AI request is still being processed. Retry with the same requestId.',
      requestId,
    });
  }

  private validateResult(response: AiResponse): AiResponse {
    if (!isValidUsage(response.usage)) {
      throw new BadGatewayException(
        'AI usage information is unavailable. The request has been recorded for accounting review.',
      );
    }
    if (response.outcome === 'blocked') {
      throw new UnprocessableEntityException(
        'The AI provider could not answer this question. Please rephrase it.',
      );
    }
    if (response.outcome === 'empty' || !response.content.trim()) {
      throw new BadGatewayException('AI provider returned an empty response.');
    }
    return response;
  }

  private mapError(error: unknown): Error {
    if (error instanceof AiProviderException) {
      this.logger.warn(
        `AI provider failed: ${error.provider}, ${error.errorType}, ${error.statusCode}`,
      );
      if (error.statusCode === 429)
        return new HttpException(
          'AI provider rate limit reached. Please try again later.',
          429,
        );
      if (error.retryable)
        return new ServiceUnavailableException(
          'AI service is temporarily unavailable. Please try again later.',
        );
      return new BadGatewayException(
        'AI provider could not process your request.',
      );
    }
    return error instanceof HttpException
      ? error
      : new ServiceUnavailableException(
          'AI service is temporarily unavailable.',
        );
  }
}
