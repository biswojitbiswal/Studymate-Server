export type AiMessageRole = 'user' | 'assistant';

export interface AiMessage {
    role: AiMessageRole;
    content: string;
}

export interface AiRequest{
    messages: AiMessage[];

    systemInstruction?: string;

    temprate?: number;

    maxOutputTokens?: number;
}