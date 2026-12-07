
import { AiRetryService } from './ai-retry.service';
import { AiProviderException } from '../exceptions/ai-provider.exception';
import { AI_PROVIDER_TYPE } from '../ai.constant';

describe('AiRetryService', () => {
    let service: AiRetryService;

    beforeEach(() => {
        service = new AiRetryService();

        // Keep tests fast and predictable.
        (service as any).baseDelayMs = 1;
        (service as any).maxDelayMs = 10;

        jest.spyOn(service as any, 'wait')
            .mockResolvedValue(undefined);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    const createProviderError = (
        retryable: boolean,
        retryDelayMs?: number,
    ) => new AiProviderException(
        'Test provider error',
        AI_PROVIDER_TYPE.GEMINI,
        503,
        retryable,
        undefined,
        retryable ? 'SERVICE_UNAVAILABLE' : 'QUOTA_EXHAUSTED',
        { retryDelayMs },
    );

    it('should return immediately when the request succeeds', async () => {
        const operation = jest.fn().mockResolvedValue('AI response');

        const result = await service.execute(operation);

        expect(result).toBe('AI response');
        expect(operation).toHaveBeenCalledTimes(1);
    });

    it('should retry when the error is retryable', async () => {
        const operation = jest.fn()
            .mockRejectedValueOnce(createProviderError(true))
            .mockResolvedValueOnce('AI response');

        const result = await service.execute(operation);

        expect(result).toBe('AI response');
        expect(operation).toHaveBeenCalledTimes(2);
    });

    it('should not retry when the error is not retryable', async () => {
        const error = createProviderError(false);

        const operation = jest.fn().mockRejectedValue(error);

        await expect(service.execute(operation))
            .rejects.toBe(error);

        expect(operation).toHaveBeenCalledTimes(1);
    });

    it('should stop after reaching maximum attempts', async () => {
        const error = createProviderError(true);

        const operation = jest.fn().mockRejectedValue(error);

        await expect(service.execute(operation))
            .rejects.toBe(error);

        expect(operation).toHaveBeenCalledTimes(3);
    });

    it('should respect the provider retry delay', async () => {
        const operation = jest.fn()
            .mockRejectedValueOnce(createProviderError(true, 5))
            .mockResolvedValueOnce('AI response');

        await service.execute(operation);

        expect((service as any).wait).toHaveBeenCalledWith(5);
    });

    it('should stop retrying when provider delay exceeds maximum delay', async () => {
        const error = createProviderError(true, 30);

        const operation = jest.fn().mockRejectedValue(error);

        await expect(service.execute(operation))
            .rejects.toBe(error);

        expect(operation).toHaveBeenCalledTimes(1);
        expect((service as any).wait).not.toHaveBeenCalled();
    });
});
