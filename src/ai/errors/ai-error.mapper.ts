
import { AiProviderType } from '../ai.constant';
import {
    AiErrorMetadata,
    AiErrorType,
    AiProviderException,
} from '../exceptions/ai-provider.exception';

export class AiErrorMapper {
    static toProviderException(
        error: unknown,
        provider: AiProviderType,
    ): AiProviderException {
        const err = error as any;

        // 1. Parse JSON error messages when available.
        let parsedMessage: any;

        if (typeof err?.message === 'string') {
            try {
                parsedMessage = JSON.parse(err.message);
            } catch {
                parsedMessage = undefined;
            }
        }

        // 2. Normalize the provider error structure.
        const providerError =
            err?.error ??
            parsedMessage?.error ??
            {};

        const statusCode = Number(
            err?.status ??
            err?.statusCode ??
            providerError?.code ??
            0,
        ) || undefined;

        const errorCode =
            err?.code ??
            providerError?.status;

        const message =
            providerError?.message ??
            err?.message ??
            'Unknown AI provider error';

        const details = Array.isArray(err?.details)
            ? err.details
            : Array.isArray(providerError?.details)
                ? providerError.details
                : [];

        // 3. Extract structured quota information.
        const metadata: AiErrorMetadata = {};

        let hasQuotaExhaustionEvidence = false;

        for (const detail of details) {
            if (!detail || typeof detail !== 'object') {
                continue;
            }

            if (detail.quotaId) {
                metadata.quotaId = detail.quotaId;
            }

            if (detail.quotaMetric) {
                metadata.quotaMetric = detail.quotaMetric;
            }

            const detailType = detail['@type'] ?? '';

            // Google quota failure information.
            if (
                typeof detailType === 'string' &&
                detailType.includes('QuotaFailure')
            ) {
                hasQuotaExhaustionEvidence = true;
            }

            // Extract RetryInfo duration.
            if (
                typeof detailType === 'string' &&
                detailType.includes('RetryInfo')
            ) {
                const duration = detail.retryDelay;

                if (typeof duration === 'string') {
                    const match = duration.match(
                        /^(\d+(?:\.\d+)?)s$/,
                    );

                    if (match) {
                        const seconds = Number(match[1]);

                        if (Number.isFinite(seconds)) {
                            metadata.retryDelayMs =
                                seconds * 1000;
                        }
                    }
                }
            }
        }

        // 4. Detect known network errors.
        const networkErrors = [
            'ECONNRESET',
            'ETIMEDOUT',
            'EAI_AGAIN',
            'ECONNREFUSED',
        ];

        const isNetworkError =
            typeof errorCode === 'string' &&
            networkErrors.includes(errorCode);

        // 5. Detect quota exhaustion.
        const isQuotaExhausted =
            hasQuotaExhaustionEvidence ||
            /daily limit|per.day|quota exceeded|billing|resource exhausted/i.test(
                message,
            );

        // 6. Classify the error.
        let errorType: AiErrorType = 'UNKNOWN';

        if (isQuotaExhausted) {
            errorType = 'QUOTA_EXHAUSTED';
        } else if (statusCode === 429) {
            errorType = 'RATE_LIMIT';
        } else if (statusCode === 504) {
            errorType = 'DEADLINE_EXCEEDED';
        } else if (isNetworkError) {
            errorType = 'NETWORK_ERROR';
        } else if (
            [500, 502, 503].includes(statusCode ?? 0)
        ) {
            errorType = 'SERVICE_UNAVAILABLE';
        }

        // 7. Decide whether the error is retryable.
        const retryable =
            errorType === 'RATE_LIMIT' ||
            errorType === 'DEADLINE_EXCEEDED' ||
            errorType === 'NETWORK_ERROR' ||
            errorType === 'SERVICE_UNAVAILABLE';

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
