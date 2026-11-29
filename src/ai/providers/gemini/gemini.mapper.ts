import { GenerateContentResponse } from "@google/genai";
import { Injectable, NotFoundException } from "@nestjs/common";
import { AI_PROVIDER_TYPE } from "ai/ai.constant";
import { AiResponse } from "ai/contracts/ai-response.interface";

@Injectable()
export class GeminiMapper {
    toAiResponse(
        response: GenerateContentResponse,
        model: string,
    ): AiResponse {
        const content = response.text;

        if (!content) {
            throw new NotFoundException('Gemini returned an empty response')
        }

        const usageMetadata = response.usageMetadata;

        return {
            content,
            provider: AI_PROVIDER_TYPE.GEMINI,
            model,
            usage: usageMetadata
                ? {
                    inputTokens: usageMetadata.promptTokenCount ?? 0,
                    outputTokens: usageMetadata.candidatesTokenCount ?? 0,
                    thoughtsTokenCount: usageMetadata.thoughtsTokenCount ?? 0,
                    totalTokens: usageMetadata.totalTokenCount ?? 0,
                }
                : undefined,
        };
    }
}