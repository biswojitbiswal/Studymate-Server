import { AiProviderType } from "../ai.constant";


export type AiErrorType =
    | "RATE_LIMIT"
    | "QUOTA_EXHAUSTED"
    | "SERVICE_UNAVAILABLE"
    | "DEADLINE_EXCEEDED"
    | "NETWORK_ERROR"
    | "UNKNOWN";

export interface AiErrorMetadata {
    quotaId?: string;
    quotaMetric?: string;
    retryDelayMs?: number;
}


export class AiProviderException extends Error {
    constructor(
        message: string,
        public readonly provider: AiProviderType,
        public readonly statusCode?: number,
        public readonly retryable: boolean = false,
        public readonly originalError?: unknown,
        public readonly errorType: AiErrorType = "UNKNOWN",
        public readonly metadata?: AiErrorMetadata,
    ) {
        super(message);

        this.name = "AiProviderException";
    }
}