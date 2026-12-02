import { AiProviderType } from "../ai.constant";
import { AiErrorMetadata, AiErrorType, AiProviderException } from "../exceptions/ai-provider.exception";

export class AiErrorMapper {

    static toProviderException(
        error: unknown,
        provider: AiProviderType,
    ): AiProviderException {

        const err = error as any;

        let parsedMessage: any;
        try {
            parsedMessage = typeof err?.message === 'string' ? JSON.parse(err.message) : undefined;
        } catch {
            parsedMessage = undefined;
        }

        const providerError = err?.error ?? parsedMessage?.error ?? {};

        const statusCode = Number(
            err?.status ??
            err?.statusCode ??
            providerError?.code ??
            0
        ) || undefined;

        const errorCode = err?.code ?? providerError?.status;

        const message =
            providerError?.message ?? err?.message ?? "Unknown AI provider error";

        const details = err?.details ?? providerError?.details ?? []

        const detailText = JSON.stringify(details);

        const isNetworkError = [
            'ECONNRESET',
            'ETIMEDOUT',
            'EAI_AGAIN',
            'ECONNREFUSED',
        ].includes(errorCode);

        const isQuotaExhausted =
            /daily limit|per.day|quota exceeded|billing|resource exhausted/i.test(
                `${message} ${detailText}`,
            );

        const isRateLimited =
            statusCode === 429 && !isQuotaExhausted;

        const isTemporaryFailure =
            [500, 502, 503, 504].includes(statusCode ?? 0);

        let errorType: AiErrorType = 'UNKNOWN';

        if (isQuotaExhausted) {
            errorType = 'QUOTA_EXHAUSTED';
        } else if (isRateLimited) {
            errorType = 'RATE_LIMIT';
        } else if (statusCode === 504) {
            errorType = 'DEADLINE_EXCEEDED';
        } else if (isNetworkError) {
            errorType = 'NETWORK_ERROR';
        } else if (isTemporaryFailure) {
            errorType = 'SERVICE_UNAVAILABLE';
        }

        const retryable =
            errorType === 'RATE_LIMIT' ||
            errorType === 'DEADLINE_EXCEEDED' ||
            errorType === 'NETWORK_ERROR' ||
            errorType === 'SERVICE_UNAVAILABLE';

        const metadata: AiErrorMetadata = {};

        // Extract quota information when the provider supplies it.
        for (const detail of details) {
            if (detail?.quotaId) {
                metadata.quotaId = detail.quotaId;
            }

            if (detail?.quotaMetric) {
                metadata.quotaMetric = detail.quotaMetric;
            }

            // RetryInfo may provide a duration such as "2s".
            if (detail?.['@type']?.includes('RetryInfo')) {
                const duration = detail?.retryDelay;

                if (typeof duration === 'string') {
                    const seconds = Number.parseFloat(duration);

                    if (Number.isFinite(seconds)) {
                        metadata.retryDelayMs = seconds * 1000;
                    }
                }
            }
        }

        return new AiProviderException(
            message,
            provider,
            statusCode,
            retryable,
            error,
            errorType,
            metadata,
        );
    }
}