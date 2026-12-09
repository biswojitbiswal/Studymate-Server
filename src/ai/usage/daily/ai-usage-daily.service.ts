import { BadRequestException, Injectable } from "@nestjs/common";
import { PrismaService } from "prisma/prisma.service";
import { AIUsageData } from "./interfaces/ai-usage-data.interface";
import { Prisma } from "@prisma/client";

@Injectable()
export class AIUsageDailyService {
    constructor(
        private readonly prisma: PrismaService
    ) { }


    private getTodayRange() {
        const now = new Date();

        const start = new Date(
            Date.UTC(
                now.getUTCFullYear(),
                now.getUTCMonth(),
                now.getUTCDate(),
            ),
        );

        const end = new Date(start);
        end.setUTCDate(end.getUTCDate() + 1);

        return { start, end };
    }

    private validatePagination(page: number, limit: number) {
        if (
            !Number.isInteger(page) ||
            !Number.isInteger(limit) ||
            page < 1 ||
            limit < 1 ||
            limit > 100
        ) {
            throw new BadRequestException('Invalid pagination parameters');
        }
    }

    async getTodayUsage(userId: string) {
        const { start } = this.getTodayRange();

        const usage = await this.prisma.aiUsageDaily.findUnique({
            where: {
                userId_date: { userId, date: start },
            },
        });

        return (
            usage ?? {
                userId,
                date: start,
                inputToken: 0,
                outputToken: 0,
                thoughtsTokens: 0,
                totalToken: 0,
                totalRequests: 0,
                estimatedCost: 0,
            }
        );
    }

    async getUserDailyUsage(userId: string, date: Date) {
        if (Number.isNaN(date.getTime())) {
            throw new BadRequestException('Invalid date');
        }

        const start = new Date(
            Date.UTC(
                date.getUTCFullYear(),
                date.getUTCMonth(),
                date.getUTCDate(),
            ),
        );

        return this.prisma.aiUsageDaily.findUnique({
            where: {
                userId_date: { userId, date: start },
            },
        });
    }

    async getDailyUsageHistory(
        userId: string,
        page = 1,
        limit = 20,
    ) {
        this.validatePagination(page, limit);

        const skip = (page - 1) * limit;

        const [usage, total] = await Promise.all([
            this.prisma.aiUsageDaily.findMany({
                where: { userId },
                orderBy: { date: 'desc' },
                skip,
                take: limit,
            }),
            this.prisma.aiUsageDaily.count({
                where: { userId },
            }),
        ]);

        return {
            data: usage,
            meta: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit),
            },
        };
    }

    async incrementUsage(userId: string, usageData: AIUsageData, tx: Prisma.TransactionClient = this.prisma) {
        const {
            inputTokens,
            outputTokens,
            thoughtsTokens,
            totalTokens,
            estimatedCost = 0,
        } = usageData;

        const values = [
            inputTokens,
            outputTokens,
            thoughtsTokens,
            totalTokens,
            estimatedCost,
        ];

        if (values.some((value) => !Number.isFinite(value) || value < 0)) {
            throw new BadRequestException('Invalid usage values');
        }

        const { start } = this.getTodayRange();

        return await tx.aiUsageDaily.upsert({
            where: {
                userId_date: { userId, date: start },
            },

            create: {
                userId,
                date: start,
                inputToken: inputTokens,
                outputToken: outputTokens,
                thoughtsTokens,
                totalToken: totalTokens,
                totalRequests: 1,
                estimatedCost,
            },

            update: {
                inputToken: { increment: inputTokens },
                outputToken: { increment: outputTokens },
                thoughtsTokens: { increment: thoughtsTokens },
                totalToken: { increment: totalTokens },
                totalRequests: { increment: 1 },
                estimatedCost: { increment: estimatedCost },
            },
        });
    }

    async getRemainingQuota(userId: string, dailyLimit: number) {
        if (!Number.isFinite(dailyLimit) || dailyLimit < 0) {
            throw new BadRequestException('Invalid daily token limit');
        }

        const usage = await this.getTodayUsage(userId);

        const remaining = Math.max(0, dailyLimit - usage.totalToken);

        return {
            dailyLimit,
            consumed: usage.totalToken,
            remaining,
            isLimitReached: remaining === 0,
        };
    }
}