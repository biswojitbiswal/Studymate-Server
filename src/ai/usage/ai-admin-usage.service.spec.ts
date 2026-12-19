import { AIAdminUsageService } from './ai-admin-usage.service';
import { AdminUsageQueryDto } from './dtos/admin-usage-query.dto';

describe('Admin student usage overview', () => {
  let prisma: any;
  let service: AIAdminUsageService;
  const sum = {
    inputToken: 10,
    outputToken: 20,
    thoughtsTokens: 5,
    totalToken: 35,
    totalRequests: 2,
  };
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-19T12:00:00Z'));
    prisma = {
      aiUsageDaily: {
        aggregate: jest.fn().mockResolvedValue({ _sum: sum }),
        groupBy: jest
          .fn()
          .mockImplementation(async ({ by }) =>
            by[0] === 'date'
              ? [
                  {
                    date: new Date('2026-12-19T00:00:00Z'),
                    _sum: sum,
                    _count: { userId: 1 },
                  },
                ]
              : [{ userId: 'student1', _sum: sum }],
          ),
      },
      user: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest
          .fn()
          .mockResolvedValue([
            {
              id: 'student1',
              name: 'Student One',
              email: 'student@example.test',
            },
          ]),
      },
    };
    service = new AIAdminUsageService(prisma);
  });
  afterEach(() => jest.useRealTimers());
  const query = (values = {}) =>
    Object.assign(new AdminUsageQueryDto(), values);

  it('aggregates students only, fills missing dates, and returns no pricing or conversation data', async () => {
    const result = await service.getOverview(
      query({ startDate: '2026-12-18', endDate: '2026-12-19' }),
    );
    expect(result.totals).toEqual({
      inputTokens: 10,
      outputTokens: 20,
      thinkingTokens: 5,
      totalTokens: 35,
      requestAttempts: 2,
      activeStudents: 1,
    });
    expect(result.days).toHaveLength(2);
    expect(result.days[0]).toMatchObject({
      date: '2026-12-18',
      totalTokens: 0,
      activeStudents: 0,
    });
    expect(result.students.data[0]).toMatchObject({
      userId: 'student1',
      name: 'Student One',
      totalTokens: 35,
    });
    expect(prisma.aiUsageDaily.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          user: { role: 'STUDENT' },
          date: {
            gte: new Date('2026-12-18T00:00:00Z'),
            lt: new Date('2026-12-20T00:00:00Z'),
          },
        }),
      }),
    );
    expect(JSON.stringify(result)).not.toMatch(
      /estimatedCost|response|content/,
    );
  });

  it.each([
    { startDate: '2026-02-30', endDate: '2026-03-01' },
    { startDate: '2026-12-20', endDate: '2026-12-19' },
    { startDate: '2026-01-01', endDate: '2026-12-19' },
    { endDate: '2026-12-20' },
  ])(
    'rejects invalid or unbounded date ranges before querying: %j',
    async (values) => {
      await expect(service.getOverview(query(values))).rejects.toMatchObject({
        status: 400,
      });
      expect(prisma.aiUsageDaily.aggregate).not.toHaveBeenCalled();
    },
  );

  it('paginates grouped users with deterministic ordering and counts unique users across the full period', async () => {
    prisma.user.count.mockResolvedValue(25);
    const result = await service.getOverview(query({ page: 2, limit: 10 }));
    expect(prisma.aiUsageDaily.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ['userId'],
        skip: 10,
        take: 10,
        orderBy: [{ _sum: { totalToken: 'desc' } }, { userId: 'asc' }],
      }),
    );
    expect(prisma.user.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          role: 'STUDENT',
          aiUsageDaily: { some: expect.any(Object) },
        }),
      }),
    );
    expect(result.students.meta).toEqual({
      page: 2,
      limit: 10,
      total: 25,
      totalPages: 3,
    });
  });

  it('returns a valid empty overview when no usage exists', async () => {
    prisma.aiUsageDaily.aggregate.mockResolvedValue({ _sum: {} });
    prisma.aiUsageDaily.groupBy.mockResolvedValue([]);
    prisma.user.count.mockResolvedValue(0);
    const result = await service.getOverview(query());
    expect(result.totals.totalTokens).toBe(0);
    expect(result.days).toHaveLength(30);
    expect(result.students).toMatchObject({
      data: [],
      meta: { total: 0, totalPages: 0 },
    });
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });
});
