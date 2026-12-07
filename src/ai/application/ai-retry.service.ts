
import { Injectable, Logger } from '@nestjs/common';
import { AiProviderException } from '../exceptions/ai-provider.exception';

@Injectable()
export class AiRetryService {
    private readonly logger = new Logger(AiRetryService.name);

    private readonly maxAttempts = 3;
    private readonly baseDelayMs = 500;
    private readonly maxDelayMs = 10_000;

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

                const providerDelay = error.metadata?.retryDelayMs;

                // Stop if the provider asks us to wait longer than our maximum.
                if (
                    providerDelay !== undefined &&
                    Number.isFinite(providerDelay) &&
                    providerDelay >= 0 &&
                    providerDelay > this.maxDelayMs
                ) {
                    this.logger.warn(
                        `Provider retry delay (${providerDelay}ms) exceeds maximum allowed delay (${this.maxDelayMs}ms). Stopping retries.`,
                    );

                    throw error;
                }

                const exponentialDelay = Math.min(
                    this.baseDelayMs * 2 ** (attempt - 1),
                    this.maxDelayMs,
                );

                const jitterDelay = Math.floor(
                    Math.random() * exponentialDelay,
                );

                const delay =
                    providerDelay !== undefined &&
                        Number.isFinite(providerDelay) &&
                        providerDelay >= 0
                        ? Math.max(jitterDelay, providerDelay)
                        : jitterDelay;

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
