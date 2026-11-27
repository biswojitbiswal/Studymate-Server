export const AI_PROVIDER = Symbol('AI_PROVIDER');

export const AI_PROVIDER_TYPE = {
    GEMINI: 'gemini',
    OPENAI: 'openai',
} as const;

export type AiProviderType = (typeof AI_PROVIDER_TYPE)[keyof typeof AI_PROVIDER_TYPE];