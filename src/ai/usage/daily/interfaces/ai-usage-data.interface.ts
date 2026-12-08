export interface AIUsageData {
  inputTokens: number;
  outputTokens: number;
  thoughtsTokens: number;
  totalTokens: number;
  estimatedCost?: number;
}