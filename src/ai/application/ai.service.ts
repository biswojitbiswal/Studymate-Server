import { Inject, Injectable } from "@nestjs/common";
import { AI_PROVIDER } from "ai/ai.constant";
import { AiProvider } from "ai/contracts/ai-provider.interface";
import { AiRequest } from "ai/contracts/ai-request.interface";
import { AiResponse } from "ai/contracts/ai-response.interface";

@Injectable()
export class AiService{
    constructor(
        @Inject(AI_PROVIDER)
        private readonly aiProvider: AiProvider,
    ) {}

    async generateText(request: AiRequest): Promise<AiResponse>{
        return this.aiProvider.generateText(request);
    }
}