import { GeminiProvider } from './gemini.provider';
import { GeminiMapper } from './gemini.mapper';

describe('Gemini Developer API token counting with the installed SDK', () => {
  it('serializes the complete prompt without using unsupported SDK configuration', async () => {
    const previousKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'test-key';
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ totalTokens: 42 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    try {
      const provider = new GeminiProvider(new GeminiMapper());
      await expect(
        provider.countTokens({
          messages: [
            { role: 'user', content: 'Question' },
            { role: 'assistant', content: 'Previous answer' },
            { role: 'user', content: 'Follow-up' },
          ],
          systemInstruction: 'Teaching instructions',
        }),
      ).resolves.toBe(42);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
      expect(body.contents).toBeUndefined();
      expect(body.generateContentRequest).toMatchObject({
        model: expect.stringMatching(/^models\//),
        contents: [
          { role: 'user', parts: [{ text: 'Question' }] },
          { role: 'model', parts: [{ text: 'Previous answer' }] },
          { role: 'user', parts: [{ text: 'Follow-up' }] },
        ],
        systemInstruction: { parts: [{ text: 'Teaching instructions' }] },
      });
    } finally {
      fetchMock.mockRestore();
      if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = previousKey;
    }
  });
});
