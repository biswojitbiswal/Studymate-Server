import { GoogleGenAI } from "@google/genai";
import { Injectable, NotFoundException } from "@nestjs/common";
import { AiProvider } from "ai/contracts/ai-provider.interface";
import { GeminiMapper } from "./gemini.mapper";
import { AiRequest } from "ai/contracts/ai-request.interface";
import { AiResponse } from "ai/contracts/ai-response.interface";
import { AiErrorMapper } from "ai/errors/ai-error.mapper";
import { AI_PROVIDER_TYPE } from "ai/ai.constant";

@Injectable()
export class GeminiProvider implements AiProvider {
    private readonly genAi: GoogleGenAI;
    private readonly model: string;

    constructor(
        private readonly geminiMapper: GeminiMapper,
    ) {
        const apiKey = process.env.GEMINI_API_KEY;

        if (!apiKey) {
            throw new NotFoundException('GEMINI_API_KEY is not configured');
        }

        this.genAi = new GoogleGenAI({
            apiKey,
            httpOptions: {
                timeout: 20_000,

                retryOptions: {
                    attempts: 1,
                },
            },
        });

        this.model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
    }

    async generateText(request: AiRequest): Promise<AiResponse> {
        try {
            const response = await this.genAi.models.generateContent({
                model: this.model,

                contents: request.messages.map((message) => ({
                    role: message.role === 'assistant' ? 'model' : 'user',
                    parts: [{ text: message.content }],
                })),

                config: {
                    systemInstruction: request.systemInstruction,
                    temperature: request.temprate,
                    maxOutputTokens: request.maxOutputTokens
                }
            })

            return this.geminiMapper.toAiResponse(
                response,
                this.model,
            );
        } catch (error) {
            if (error && typeof error === 'object') {
                const err = error as any;

                console.error('Gemini error status:', err.status);
                console.error('Gemini error message:', err.message);
                console.error('Gemini error details:', err.details);
            }

            throw AiErrorMapper.toProviderException(
                error,
                AI_PROVIDER_TYPE.GEMINI,
            );
        }
    }
}