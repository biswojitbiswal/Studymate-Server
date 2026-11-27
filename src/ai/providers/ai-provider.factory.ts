import { Injectable } from "@nestjs/common";
import { GeminiProvider } from "./gemini/gemini.provider";
import { AiProvider } from "ai/contracts/ai-provider.interface";
import { AI_PROVIDER_TYPE } from "ai/ai.constant";

@Injectable()
export class AiProviderFactory {
    constructor(private readonly geminiProvider: GeminiProvider) { }

    create(providerType: string): AiProvider {
        switch (providerType) {
            case AI_PROVIDER_TYPE.GEMINI:
                return this.geminiProvider;

            case AI_PROVIDER_TYPE.OPENAI:
                throw new Error('OpenAI provider not configured yet.');

            default:
                throw new Error(
                    `Unsupported AI provider: ${providerType}`,
                );
        }
    }
}