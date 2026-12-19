import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { utcDay } from './usage-validation';

const DAY_MS = 86_400_000;

@Injectable()
export class AIActivityService {
  constructor(private readonly prisma: PrismaService) {}

  async getActivity(userId: string) {
    const today = utcDay();
    const start = new Date(today.getTime() - 89 * DAY_MS);
    const end = new Date(today.getTime() + DAY_MS);
    const [usage, answers] = await Promise.all([
      this.prisma.aiUsageDaily.findMany({
        where: { userId, date: { gte: start, lt: end } },
        orderBy: { date: 'asc' },
        select: {
          date: true,
          inputToken: true,
          outputToken: true,
          thoughtsTokens: true,
          totalToken: true,
          totalRequests: true,
          reservedTokens: true,
        },
      }),
      this.prisma.aIMessage.findMany({
        where: {
          conversation: { userId, feature: 'STUDY_ASSISTANT' },
          role: 'ASSISTANT',
          status: 'COMPLETED',
          createdAt: { gte: start, lt: end },
        },
        select: { createdAt: true },
      }),
    ]);
    const byDate = new Map(
      usage.map((row) => [row.date.toISOString().slice(0, 10), row]),
    );
    const completed = new Map<string, number>();
    for (const answer of answers) {
      const key = answer.createdAt.toISOString().slice(0, 10);
      completed.set(key, (completed.get(key) ?? 0) + 1);
    }
    const days = Array.from({ length: 90 }, (_, index) => {
      const date = new Date(start.getTime() + index * DAY_MS)
        .toISOString()
        .slice(0, 10);
      const row = byDate.get(date);
      return {
        date,
        completedQuestions: completed.get(date) ?? 0,
        inputTokens: row?.inputToken ?? 0,
        outputTokens: row?.outputToken ?? 0,
        thinkingTokens: row?.thoughtsTokens ?? 0,
        totalTokens: row?.totalToken ?? 0,
        requestAttempts: row?.totalRequests ?? 0,
        reservedTokens: row?.reservedTokens ?? 0,
      };
    });
    let best = 0;
    let run = 0;
    for (const day of days) {
      run = day.completedQuestions > 0 ? run + 1 : 0;
      best = Math.max(best, run);
    }
    let current = 0;
    // Yesterday's streak stays active until the current UTC day has ended.
    let cursor =
      days.at(-1)!.completedQuestions > 0 ? days.length - 1 : days.length - 2;
    while (cursor >= 0 && days[cursor].completedQuestions > 0) {
      current++;
      cursor--;
    }
    return {
      timezone: 'UTC',
      generatedAt: new Date(),
      days,
      streak: {
        current,
        best,
        activeToday: days.at(-1)!.completedQuestions > 0,
        windowDays: 90,
      },
    };
  }
}
