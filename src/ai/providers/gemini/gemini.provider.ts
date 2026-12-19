import { GoogleGenAI } from '@google/genai';
import { BadGatewayException, Injectable } from '@nestjs/common';
import { AiProvider } from 'ai/contracts/ai-provider.interface';
import { GeminiMapper } from './gemini.mapper';
import { AiRequest } from 'ai/contracts/ai-request.interface';
import { AiResponse } from 'ai/contracts/ai-response.interface';
import { AiErrorMapper } from 'ai/errors/ai-error.mapper';
import { AI_PROVIDER_TYPE } from 'ai/ai.constant';

@Injectable()
export class GeminiProvider implements AiProvider {
  private readonly genAi: GoogleGenAI;
  readonly model: string;
  readonly provider = AI_PROVIDER_TYPE.GEMINI;

  constructor(private readonly geminiMapper: GeminiMapper) {
    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
      throw new Error('GEMINI_API_KEY is not configured');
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
          temperature: request.temperature,
          maxOutputTokens: request.maxOutputTokens,
          candidateCount: 1,
        },
      });

      return this.geminiMapper.toAiResponse(response, this.model);
    } catch (error) {
      throw AiErrorMapper.toProviderException(error, AI_PROVIDER_TYPE.GEMINI);
    }
  }

  async countTokens(request: AiRequest): Promise<number> {
    let totalTokens: number | undefined;
    try {
      const contents = request.messages.map((message) => ({
        role: message.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: message.content }],
      }));
      const response = await this.genAi.models.countTokens({
        model: this.model,
        contents,
        // Developer API supports the full prompt via generateContentRequest.
        // The SDK's config.systemInstruction is restricted to Vertex mode.
        // extraBody carries the REST field until the SDK exposes it directly.
        config: {
          httpOptions: {
            extraBody: {
              contents: undefined,
              generateContentRequest: {
                model: this.model.startsWith('models/')
                  ? this.model
                  : `models/${this.model}`,
                contents,
                ...(request.systemInstruction
                  ? {
                      systemInstruction: {
                        parts: [{ text: request.systemInstruction }],
                      },
                    }
                  : {}),
              },
            },
          },
        },
      });
      totalTokens = response.totalTokens;
    } catch (error) {
      throw AiErrorMapper.toProviderException(error, this.provider);
    }
    if (!Number.isSafeInteger(totalTokens) || totalTokens! < 1) {
      throw new BadGatewayException(
        'AI provider returned an invalid input token count.',
      );
    }
    return totalTokens!;
  }
}
