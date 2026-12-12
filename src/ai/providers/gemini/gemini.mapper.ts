import { GenerateContentResponse } from '@google/genai';
import { Injectable } from '@nestjs/common';
import { AI_PROVIDER_TYPE } from 'ai/ai.constant';
import { AiResponse } from 'ai/contracts/ai-response.interface';
import { isValidUsage } from '../../usage/usage-validation';

@Injectable()
export class GeminiMapper {
  toAiResponse(response: GenerateContentResponse, model: string): AiResponse {
    const content = response.text ?? '';
    const usageMetadata = response.usageMetadata;
    const usage = usageMetadata
      ? {
          inputTokens: usageMetadata.promptTokenCount,
          outputTokens: usageMetadata.candidatesTokenCount ?? 0,
          thoughtsTokens: usageMetadata.thoughtsTokenCount ?? 0,
          totalTokens: usageMetadata.totalTokenCount,
        }
      : undefined;
    const finishReason = response.candidates?.[0]?.finishReason;
    const blocked =
      !!response.promptFeedback?.blockReason ||
      (!!finishReason && !['STOP', 'MAX_TOKENS'].includes(finishReason));

    return {
      content,
      provider: AI_PROVIDER_TYPE.GEMINI,
      model,
      outcome: blocked
        ? 'blocked'
        : !content.trim()
          ? 'empty'
          : finishReason === 'MAX_TOKENS'
            ? 'truncated'
            : 'success',
      usage: isValidUsage(usage) ? usage : undefined,
    };
  }
}
