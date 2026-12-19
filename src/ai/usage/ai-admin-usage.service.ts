import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { utcDay } from './usage-validation';
import { AdminUsageQueryDto } from './dtos/admin-usage-query.dto';

const DAY_MS = 86_400_000;
const sums = {
  inputToken: true,
  outputToken: true,
  thoughtsTokens: true,
  totalToken: true,
  totalRequests: true,
} as const;
const counters = (sum: {
  inputToken?: number | null;
  outputToken?: number | null;
  thoughtsTokens?: number | null;
  totalToken?: number | null;
  totalRequests?: number | null;
}) => ({
  inputTokens: sum.inputToken ?? 0,
  outputTokens: sum.outputToken ?? 0,
  thinkingTokens: sum.thoughtsTokens ?? 0,
  totalTokens: sum.totalToken ?? 0,
  requestAttempts: sum.totalRequests ?? 0,
});

@Injectable()
export class AIAdminUsageService {
  constructor(private readonly prisma: PrismaService) {}

  async getOverview(query: AdminUsageQueryDto) {
    const today = utcDay();
    const parseDate = (value: string) => {
      const date = new Date(`${value}T00:00:00Z`);
      if (
        Number.isNaN(date.getTime()) ||
        date.toISOString().slice(0, 10) !== value
      )
        throw new BadRequestException(
          'Use a valid calendar date in YYYY-MM-DD format.',
        );
      return date;
    };
    const end = query.endDate ? parseDate(query.endDate) : today;
    const start = query.startDate
      ? parseDate(query.startDate)
      : new Date(end.getTime() - 29 * DAY_MS);
    const dayCount = (end.getTime() - start.getTime()) / DAY_MS + 1;
    if (dayCount < 1 || dayCount > 90 || end > today)
      throw new BadRequestException(
        'Choose a date range of 1–90 days ending today or earlier (UTC).',
      );
    const date = { gte: start, lt: new Date(end.getTime() + DAY_MS) };
    const activity: Prisma.AiUsageDailyWhereInput = {
      date,
      OR: [{ totalRequests: { gt: 0 } }, { totalToken: { gt: 0 } }],
    };
    const where: Prisma.AiUsageDailyWhereInput = {
      ...activity,
      user: { role: 'STUDENT' },
    };
    const [total, daily, students, activeStudents] = await Promise.all([
      this.prisma.aiUsageDaily.aggregate({ where, _sum: sums }),
      this.prisma.aiUsageDaily.groupBy({
        by: ['date'],
        where,
        _sum: sums,
        _count: { userId: true },
        orderBy: { date: 'asc' },
      }),
      this.prisma.aiUsageDaily.groupBy({
        by: ['userId'],
        where,
        _sum: sums,
        orderBy: [{ _sum: { totalToken: 'desc' } }, { userId: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.user.count({
        where: { role: 'STUDENT', aiUsageDaily: { some: activity } },
      }),
    ]);
    const users = students.length
      ? await this.prisma.user.findMany({
          where: {
            id: { in: students.map((row) => row.userId) },
            role: 'STUDENT',
          },
          select: { id: true, name: true, email: true },
        })
      : [];
    const byDate = new Map(
      daily.map((row) => [row.date.toISOString().slice(0, 10), row]),
    );
    const byUser = new Map(users.map((user) => [user.id, user]));
    return {
      timezone: 'UTC',
      generatedAt: new Date(),
      range: {
        startDate: start.toISOString().slice(0, 10),
        endDate: end.toISOString().slice(0, 10),
      },
      totals: { ...counters(total._sum), activeStudents },
      days: Array.from({ length: dayCount }, (_, index) => {
        const day = new Date(start.getTime() + index * DAY_MS)
          .toISOString()
          .slice(0, 10);
        const row = byDate.get(day);
        return {
          date: day,
          ...counters(row?._sum ?? {}),
          activeStudents: row?._count.userId ?? 0,
        };
      }),
      students: {
        data: students.map((row) => ({
          userId: row.userId,
          name: byUser.get(row.userId)?.name ?? null,
          email: byUser.get(row.userId)?.email ?? null,
          ...counters(row._sum),
        })),
        meta: {
          page: query.page,
          limit: query.limit,
          total: activeStudents,
          totalPages: Math.ceil(activeStudents / query.limit),
        },
      },
    };
  }
}
