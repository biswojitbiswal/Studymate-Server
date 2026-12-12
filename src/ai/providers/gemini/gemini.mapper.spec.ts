import { GenerateContentResponse } from '@google/genai';
import { GeminiMapper } from './gemini.mapper';

const makeResponse = (value: Record<string, unknown>) =>
  value as unknown as GenerateContentResponse;
describe('GeminiMapper', () => {
  const mapper = new GeminiMapper();
  const usageMetadata = {
    promptTokenCount: 20,
    candidatesTokenCount: 30,
    thoughtsTokenCount: 10,
    totalTokenCount: 60,
  };
  it('normalizes thinking tokens and preserves actual usage for an empty response', () => {
    expect(
      mapper.toAiResponse(makeResponse({ text: '', usageMetadata }), 'test'),
    ).toMatchObject({
      content: '',
      outcome: 'empty',
      usage: {
        inputTokens: 20,
        outputTokens: 30,
        thoughtsTokens: 10,
        totalTokens: 60,
      },
    });
  });
  it('distinguishes a provider block from an empty response', () => {
    expect(
      mapper.toAiResponse(
        makeResponse({
          promptFeedback: { blockReason: 'SAFETY' },
          usageMetadata,
        }),
        'test',
      ).outcome,
    ).toBe('blocked');
  });
  it('marks an otherwise useful truncated response', () => {
    expect(
      mapper.toAiResponse(
        makeResponse({
          text: 'Partial answer',
          candidates: [{ finishReason: 'MAX_TOKENS' }],
          usageMetadata,
        }),
        'test',
      ).outcome,
    ).toBe('truncated');
  });
  it.each([
    undefined,
    { ...usageMetadata, totalTokenCount: undefined },
    { ...usageMetadata, promptTokenCount: -1 },
    { ...usageMetadata, totalTokenCount: 1 },
    { ...usageMetadata, candidatesTokenCount: 1.5 },
  ])(
    'does not silently turn invalid usage metadata into valid zero usage: %j',
    (usageMetadata) => {
      expect(
        mapper.toAiResponse(
          makeResponse({ text: 'Answer', usageMetadata }),
          'test',
        ).usage,
      ).toBeUndefined();
    },
  );
});
