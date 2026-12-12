import { AiProviderType } from '../ai.constant';

export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
  thoughtsTokens: number;
  totalTokens: number;
}

export interface AiResponse {
  content: string;
  provider: AiProviderType;
  model: string;
  usage?: AiUsage;
  outcome: 'success' | 'blocked' | 'empty' | 'truncated';
}
