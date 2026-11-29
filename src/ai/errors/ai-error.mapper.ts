import { AiProviderType } from "../ai.constant";
import { AiProviderException } from "../exceptions/ai-provider.exception";

export class AiErrorMapper {

    static toProviderException(
        error: unknown,
        provider: AiProviderType,
    ): AiProviderException {

        const err = error as any;

        const statusCode = Number(
            err?.status ??
            err?.statusCode ??
            err?.error?.code ??
            0
        ) || undefined;

        const errorCode = err?.code;

        const message =
            err?.message ||
            "Unknown AI provider error";

        const networkErrors = [
            "ECONNRESET",
            "ETIMEDOUT",
            "EAI_AGAIN",
            "ECONNREFUSED",
        ];

        const isNetworkError =
            networkErrors.includes(errorCode);

        const isRetryableStatus =
            statusCode !== undefined &&
            [429, 500, 502, 503, 504].includes(statusCode);

        // A 429 caused by a permanent quota limit
        // should not be retried repeatedly.
        const isQuotaExhausted =
            statusCode === 429 &&
            /quota|daily limit|per.day|billing/i.test(message);

        const retryable =
            (isNetworkError || isRetryableStatus) &&
            !isQuotaExhausted;

        return new AiProviderException(
            message,
            provider,
            statusCode,
            retryable,
            error,
        );
    }
}