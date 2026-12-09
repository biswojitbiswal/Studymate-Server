import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { PrismaService } from "prisma/prisma.service";
import { AIUsageLimitService } from "./limits/ai-usage-limit.service";
import { AIUsageLogService } from "./usage-logs/ai-usage-log.service";
import { AIUsageDailyService } from "./daily/ai-usage-daily.service";
import { AIUsageData } from "./daily/interfaces/ai-usage-data.interface";


type UsageLogContext = Omit<
    Parameters<AIUsageLogService['create']>[0],
    'inputToken' | 'outputToken' | 'thoughtsTokens' | 'totalToken'
>;

@Injectable()
export class AIUsageService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly usageLimitService: AIUsageLimitService,
        private readonly usageLogService: AIUsageLogService,
        private readonly usageDailyService: AIUsageDailyService
    ) { }

    async checkusage(userId: string, role: string, estimatedTokens = 1) {
        if (!Number.isInteger(estimatedTokens) || estimatedTokens < 1) {
            throw new BadRequestException('Invalid Estimated Token Count');
        }

        const policy = await this.usageLimitService.findByRole(role);

        if (!policy) {
            throw new ForbiddenException('AI access is disabled for your role')
        }

        const quota = await this.usageDailyService.getRemainingQuota(userId, policy.dailyTokenLimit);

        if (quota.isLimitReached || estimatedTokens > quota.remaining) {
            throw new HttpException(
                "Insufficent daily AI token limit",
                HttpStatus.TOO_MANY_REQUESTS,
            )
        }

        return {
            allowed: true,
            ...quota
        }
    }


    async recordUsage(context: UsageLogContext, usageData: AIUsageData){
        return await this.prisma.$transaction(async(tx) => {
            const log = await this.usageLogService.create(
                {
                    ...context,
                    inputToken: usageData.inputTokens,
                    outputToken: usageData.outputTokens,
                    thoughtsTokens: usageData.thoughtsTokens,
                    totalToken: usageData.totalTokens
                },
                tx
            )

            const dailyUsage = await this.usageDailyService.incrementUsage(
                context.userId,
                usageData,
                tx,
            )

            return {
                log,
                dailyUsage,
            }
        })
    }


    async getUsageSummary(userId: string, role: string){
        const policy = await this.usageLimitService.findByRole(role);

        const usage = await this.usageDailyService.getTodayUsage(userId);

        const remaining = Math.max(0, policy.dailyTokenLimit - usage.totalToken);

        return {
            userId,
            role,
            date: usage.date,
            isEnabled: policy.isEnabled,
            dailyLimit: policy.dailyTokenLimit,
            consumed: usage.totalToken,
            remaining,

            inputTokens: usage.inputToken,
            outputTokens: usage.outputToken,
            thoughtsTokens: usage.thoughtsTokens,

            totalRequests: usage.totalRequests,
            estimatedCost: usage.estimatedCost,

            isLimitReached: remaining === 0,
            canUseAI: policy.isEnabled && remaining > 0,
        }
    }
}