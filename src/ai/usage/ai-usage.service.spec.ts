import { AIUsageService } from './ai-usage.service';

describe('AIUsageService quota and summary', () => {
  let service: AIUsageService;
  let limits: any;
  let daily: any;
  let prisma: any;
  beforeEach(() => {
    limits = {
      findEnabledByRole: jest
        .fn()
        .mockResolvedValue({ isEnabled: true, dailyTokenLimit: 1000 }),
      findByRole: jest
        .fn()
        .mockResolvedValue({ isEnabled: true, dailyTokenLimit: 1000 }),
    };
    daily = {
      getRemainingQuota: jest
        .fn()
        .mockResolvedValue({ remaining: 100, isLimitReached: false }),
      getTodayUsage: jest
        .fn()
        .mockResolvedValue({
          date: new Date('2026-12-12T00:00:00Z'),
          totalToken: 200,
          reservedTokens: 300,
          unpricedRequests: 1,
          estimatedCost: 0,
        }),
    };
    prisma = { aiUsageLog: { count: jest.fn().mockResolvedValue(1) } };
    service = new AIUsageService(prisma, limits, {} as any, daily);
  });
  it.each([undefined, NaN, -1, 0, 1.5])(
    'requires a real positive estimate: %s',
    async (tokens) => {
      await expect(
        service.checkUsage('student', 'STUDENT', tokens as number),
      ).rejects.toMatchObject({ status: 400 });
    },
  );
  it('rejects an estimate larger than remaining tokens', async () => {
    await expect(
      service.checkUsage('student', 'STUDENT', 101),
    ).rejects.toMatchObject({ status: 429 });
  });
  it('includes reservations, unknown accounting, and the UTC reset in the summary', async () => {
    expect(await service.getUsageSummary('student', 'STUDENT')).toMatchObject({
      consumed: 200,
      reserved: 300,
      remaining: 500,
      pendingAccounting: 1,
      estimatedCost: null,
      resetAt: new Date('2026-12-13T00:00:00Z'),
    });
  });
});
