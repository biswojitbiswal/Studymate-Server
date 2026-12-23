import { GoogleGenAI } from '@google/genai';
import { GeminiProvider } from './gemini.provider';
import { GeminiMapper } from './gemini.mapper';

jest.mock('@google/genai', () => ({
  ...jest.requireActual('@google/genai'),
  GoogleGenAI: jest.fn(),
}));

describe('GeminiProvider request mapping', () => {
  let provider: GeminiProvider;
  let sdk: any;
  const apiKey = process.env.GEMINI_API_KEY;
  beforeEach(() => {
    process.env.GEMINI_API_KEY = 'test-key';
    sdk = {
      models: {
        countTokens: jest.fn().mockResolvedValue({ totalTokens: 45 }),
        generateContent: jest.fn().mockResolvedValue({ text: 'Answer' }),
        generateContentStream: jest.fn(),
      },
    };
    (GoogleGenAI as jest.Mock).mockImplementation(() => sdk);
    provider = new GeminiProvider(new GeminiMapper());
  });
  afterAll(() => {
    if (apiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = apiKey;
  });

  it('counts the exact same messages and system instruction used for generation', async () => {
    const request = {
      messages: [{ role: 'user' as const, content: 'Question' }],
      systemInstruction: 'Student profile and teaching instructions',
      temperature: 0.7,
      maxOutputTokens: 500,
    };
    expect(await provider.countTokens(request)).toBe(45);
    await provider.generateText(request);
    const count = sdk.models.countTokens.mock.calls[0][0];
    const generation = sdk.models.generateContent.mock.calls[0][0];
    expect(count.contents).toEqual(generation.contents);
    expect(count.config.systemInstruction).toBeUndefined();
    expect(
      count.config.httpOptions.extraBody.generateContentRequest.contents,
    ).toEqual(generation.contents);
    expect(
      count.config.httpOptions.extraBody.generateContentRequest
        .systemInstruction.parts[0].text,
    ).toBe(generation.config.systemInstruction);
    expect(generation.config).toMatchObject({
      temperature: 0.7,
      maxOutputTokens: 500,
      candidateCount: 1,
    });
  });

  it.each([undefined, NaN, -5, 1.5])(
    'rejects an invalid token-count response: %s',
    async (totalTokens) => {
      sdk.models.countTokens.mockResolvedValue({ totalTokens });
      await expect(
        provider.countTokens({
          messages: [{ role: 'user', content: 'Question' }],
        }),
      ).rejects.toMatchObject({ status: 502 });
    },
  );

  it('streams visible text, excludes thoughts, and uses final cumulative usage once', async () => {
    sdk.models.generateContentStream.mockResolvedValue(
      (async function* () {
        yield {
          candidates: [
            {
              content: {
                parts: [
                  { text: 'private thought', thought: true },
                  { text: 'Hello ' },
                ],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 10,
            candidatesTokenCount: 1,
            totalTokenCount: 11,
          },
        };
        yield {
          candidates: [
            { content: { parts: [{ text: '世界' }] }, finishReason: 'STOP' },
          ],
          usageMetadata: {
            promptTokenCount: 10,
            candidatesTokenCount: 3,
            thoughtsTokenCount: 2,
            totalTokenCount: 15,
          },
        };
      })(),
    );
    const delta = jest.fn();
    const result = await provider.generateTextStream(
      { messages: [{ role: 'user', content: 'Hi' }] },
      delta,
    );
    expect(delta.mock.calls.map(([text]) => text)).toEqual(['Hello ', '世界']);
    expect(result).toMatchObject({
      content: 'Hello 世界',
      outcome: 'success',
      usage: {
        inputTokens: 10,
        outputTokens: 3,
        thoughtsTokens: 2,
        totalTokens: 15,
      },
    });
    expect(
      sdk.models.generateContentStream.mock.calls[0][0].config,
    ).toMatchObject({ candidateCount: 1, automaticContinuation: false });
  });

  it('marks an unexpectedly ended or interrupted stream as uncertain even if its last error is a rejection', async () => {
    sdk.models.generateContentStream.mockResolvedValue(
      (async function* () {
        yield { candidates: [{ content: { parts: [{ text: 'Partial' }] } }] };
        throw { status: 429, message: 'late error' };
      })(),
    );
    await expect(
      provider.generateTextStream(
        { messages: [{ role: 'user', content: 'Hi' }] },
        () => {},
      ),
    ).rejects.toMatchObject({ statusCode: 502, retryable: false });
    sdk.models.generateContentStream.mockResolvedValue(
      (async function* () {
        yield { candidates: [{ content: { parts: [{ text: 'Partial' }] } }] };
      })(),
    );
    await expect(
      provider.generateTextStream(
        { messages: [{ role: 'user', content: 'Hi' }] },
        () => {},
      ),
    ).rejects.toMatchObject({ statusCode: 502 });
  });
});
