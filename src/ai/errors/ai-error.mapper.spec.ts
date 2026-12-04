import { AiErrorMapper } from './ai-error.mapper';
import { AI_PROVIDER_TYPE } from '../ai.constant';

describe('AiErrorMapper', () => {
  const provider = AI_PROVIDER_TYPE.GEMINI;

  it('should classify 429 as RATE_LIMIT', () => {
    const error = {
      status: 429,
      message: 'Too many requests. Please try again later.',
    };

    const result = AiErrorMapper.toProviderException(error, provider);

    expect(result.errorType).toBe('RATE_LIMIT');
    expect(result.retryable).toBe(true);
    expect(result.statusCode).toBe(429);
  });

  it('should classify exhausted quota correctly', () => {
    const error = {
      status: 429,
      message: 'Quota exceeded for this project.',
    };

    const result = AiErrorMapper.toProviderException(error, provider);

    expect(result.errorType).toBe('QUOTA_EXHAUSTED');
    expect(result.retryable).toBe(false);
  });

  it('should classify 504 as DEADLINE_EXCEEDED', () => {
    const error = {
      status: 504,
      message: 'Deadline expired before operation could complete.',
    };

    const result = AiErrorMapper.toProviderException(error, provider);

    expect(result.errorType).toBe('DEADLINE_EXCEEDED');
    expect(result.retryable).toBe(true);
    expect(result.statusCode).toBe(504);
  });

  it('should classify ECONNRESET as NETWORK_ERROR', () => {
    const error = {
      code: 'ECONNRESET',
      message: 'Connection reset by peer.',
    };

    const result = AiErrorMapper.toProviderException(error, provider);

    expect(result.errorType).toBe('NETWORK_ERROR');
    expect(result.retryable).toBe(true);
  });
});
