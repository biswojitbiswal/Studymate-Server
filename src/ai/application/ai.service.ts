import { BadGatewayException, HttpException, HttpStatus, Inject, Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { AI_PROVIDER } from "ai/ai.constant";
import { AiProvider } from "ai/contracts/ai-provider.interface";
import { AiRequest } from "ai/contracts/ai-request.interface";
import { AiResponse } from "ai/contracts/ai-response.interface";
import { AiRetryService } from "./ai-retry.service";
import { AiProviderException } from "ai/exceptions/ai-provider.exception";

@Injectable()
export class AiService {
    private readonly logger = new Logger(AiService.name);
    constructor(
        @Inject(AI_PROVIDER)
        private readonly aiProvider: AiProvider,
        private readonly aiRetryService: AiRetryService,
    ) { }

    async generateText(request: AiRequest): Promise<AiResponse> {
        try {
            return await this.aiRetryService.execute(() =>
                this.aiProvider.generateText(request),
            );
        } catch (error) {
            if (error instanceof AiProviderException) {
                this.logger.error(
                    `AI provider request failed. Provider: ${error.provider}, Status: ${error.statusCode}`,
                );

                if (error.statusCode === 429) {
                    throw new HttpException(
                        'AI usage limit reached. Please try again later.',
                        HttpStatus.TOO_MANY_REQUESTS
                    );
                }

                if (error.retryable) {
                    throw new ServiceUnavailableException(
                        'AI service is temporarily unavailable. Please try again later.',
                    );
                }

                throw new BadGatewayException(
                    'AI provider could not process your request.',
                );
            }

            throw error;
        }
    }
}