import { AiProviderType } from "../ai.constant";

export class AiProviderException extends Error {
    constructor(
        message: string,
        public readonly provider: AiProviderType,
        public readonly statusCode?: number,
        public readonly retryable: boolean = false,
        public readonly originalError?: unknown,
    ) {
        super(message);

        this.name = "AiProviderException";
    }
}