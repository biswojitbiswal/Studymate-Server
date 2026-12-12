import { AiUsage } from '../contracts/ai-response.interface';

export function isValidUsage(usage: unknown): usage is AiUsage {
  if (!usage || typeof usage !== 'object') return false;
  const value = usage as AiUsage;
  const counts = [
    value.inputTokens,
    value.outputTokens,
    value.thoughtsTokens,
    value.totalTokens,
  ];
  return (
    counts.every((count) => Number.isSafeInteger(count) && count >= 0) &&
    value.totalTokens >=
      value.inputTokens + value.outputTokens + value.thoughtsTokens
  );
}

export function utcDay(date = new Date()): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}
