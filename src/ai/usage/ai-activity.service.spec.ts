import { AIActivityService } from './ai-activity.service';

describe('Student AI activity', () => {
  let prisma: any;
  let service: AIActivityService;
  const answer = (date: string) => ({
    createdAt: new Date(`${date}T23:59:00Z`),
  });
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-19T12:00:00Z'));
    prisma = {
      aiUsageDaily: { findMany: jest.fn().mockResolvedValue([]) },
      aIMessage: { findMany: jest.fn().mockResolvedValue([]) },
    };
    service = new AIActivityService(prisma);
  });
  afterEach(() => jest.useRealTimers());

  it('scopes queries to the authenticated owner, selects no question text, and fills missing days', async () => {
    const result = await service.getActivity('student1');
    expect(result.days).toHaveLength(90);
    expect(result.days.at(-1)).toMatchObject({
      date: '2026-12-19',
      completedQuestions: 0,
      totalTokens: 0,
    });
    expect(prisma.aiUsageDaily.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'student1' }),
      }),
    );
    expect(prisma.aIMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          conversation: { userId: 'student1', feature: 'STUDY_ASSISTANT' },
          role: 'ASSISTANT',
          status: 'COMPLETED',
          createdAt: {
            gte: expect.any(Date),
            lt: new Date('2026-12-20T00:00:00Z'),
          },
        }),
        select: { createdAt: true },
      }),
    );
    expect(result.streak).toEqual({
      current: 0,
      best: 0,
      activeToday: false,
      windowDays: 90,
    });
  });

  it('counts completed answers once per active day and retains yesterday’s streak until midnight UTC', async () => {
    prisma.aIMessage.findMany.mockResolvedValue(
      ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-18'].map(answer),
    );
    prisma.aiUsageDaily.findMany.mockResolvedValue([
      {
        date: new Date('2026-12-18T00:00:00Z'),
        totalToken: 500,
        totalRequests: 3,
        inputToken: 100,
        outputToken: 200,
        thoughtsTokens: 200,
        reservedTokens: 0,
      },
    ]);
    const result = await service.getActivity('student1');
    expect(result.streak).toMatchObject({
      current: 3,
      best: 3,
      activeToday: false,
    });
    expect(result.days.at(-2)).toMatchObject({
      completedQuestions: 2,
      totalTokens: 500,
      requestAttempts: 3,
    });
  });

  it('breaks a streak on missed days and preserves the longest run in the window', async () => {
    prisma.aIMessage.findMany.mockResolvedValue(
      ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-19'].map(answer),
    );
    expect((await service.getActivity('student1')).streak).toMatchObject({
      current: 1,
      best: 3,
      activeToday: true,
    });
    prisma.aIMessage.findMany.mockResolvedValue(
      ['2026-12-10', '2026-12-11'].map(answer),
    );
    expect((await service.getActivity('student1')).streak.current).toBe(0);
  });
});
