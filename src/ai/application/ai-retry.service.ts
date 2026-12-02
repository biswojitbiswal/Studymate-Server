
import { Injectable, Logger } from '@nestjs/common';
import { AiProviderException } from '../exceptions/ai-provider.exception';

@Injectable()
export class AiRetryService {
    private readonly logger = new Logger(AiRetryService.name);

    private readonly maxAttempts = 2;
    private readonly baseDelayMs = 500;
    private readonly maxDelayMs = 1000;


    async execute<T>(
        operation: () => Promise<T>,
    ): Promise<T> {
        let attempt = 1;

        while (attempt <= this.maxAttempts) {
            this.logger.log(
                `Starting AI attempt ${attempt}/${this.maxAttempts}`,
            );

            try {
                const result = await operation();

                this.logger.log(
                    `AI request succeeded on attempt ${attempt}`,
                );

                return result;
            } catch (error) {
                console.log("provider error ========", error);
                
                const isAiProviderError =
                    error instanceof AiProviderException;

                const shouldRetry =
                    isAiProviderError && error.retryable;

                this.logger.warn(
                    `AI attempt ${attempt}/${this.maxAttempts} failed.`,
                );

                if (!shouldRetry || attempt >= this.maxAttempts) {
                    this.logger.error(
                        `AI request stopped after ${attempt} attempt(s).`,
                    );

                    throw error;
                }

                const exponentialDelay = Math.min(
                    this.baseDelayMs * 2 ** (attempt - 1),
                    this.maxDelayMs,
                );

                const delay = Math.floor(
                    Math.random() * exponentialDelay,
                );

                this.logger.warn(
                    `Retrying attempt ${attempt + 1}/${this.maxAttempts} in ${delay}ms.`,
                );

                await this.wait(delay);
                attempt++;
            }
        }

        throw new Error('AI retry process ended unexpectedly');
    }


    private wait(milliseconds: number): Promise<void> {
        return new Promise((resolve) => {
            setTimeout(resolve, milliseconds);
        });
    }
}
