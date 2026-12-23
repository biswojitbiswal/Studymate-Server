import { AiRequest } from './ai-request.interface';
import { AiResponse } from './ai-response.interface';
import { AiProviderType } from '../ai.constant';

export interface AiProvider {
  readonly provider: AiProviderType;
  readonly model: string;
  countTokens(request: AiRequest): Promise<number>;
  generateText(request: AiRequest): Promise<AiResponse>;
  generateTextStream?(
    request: AiRequest,
    onDelta: (text: string) => void,
  ): Promise<AiResponse>;
}
