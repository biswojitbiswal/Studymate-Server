import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from 'prisma/prisma.service';
import { AIUsageLimitService } from './limits/ai-usage-limit.service';
import { AIUsageLogService } from './usage-logs/ai-usage-log.service';
import { AIUsageDailyService } from './daily/ai-usage-daily.service';
import { AIUsageData } from './daily/interfaces/ai-usage-data.interface';
import { Roles } from '@prisma/client';

export type UsageLogContext = Omit<
  Parameters<AIUsageLogService['create']>[0],
  'inputToken' | 'outputToken' | 'thoughtsTokens' | 'totalToken'
>;

@Injectable()
export class AIUsageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly usageLimitService: AIUsageLimitService,
    private readonly usageLogService: AIUsageLogService,
    private readonly usageDailyService: AIUsageDailyService,
  ) {}

  async getPolicy(role: Roles) {
    return this.usageLimitService.findEnabledByRole(role);
  }

  async checkUsage(userId: string, role: Roles, estimatedTokens: number) {
    if (!Number.isSafeInteger(estimatedTokens) || estimatedTokens < 1) {
      throw new BadRequestException('Invalid Estimated Token Count');
    }

    const policy = await this.getPolicy(role);

    if (!policy.isEnabled) {
      throw new ForbiddenException('AI access is disabled for your role');
    }

    const quota = await this.usageDailyService.getRemainingQuota(
      userId,
      policy.dailyTokenLimit,
    );

    if (quota.isLimitReached || estimatedTokens > quota.remaining) {
      throw new HttpException(
        'Insufficient daily AI token quota',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return {
      allowed: true,
      ...quota,
    };
  }

  async recordUsage(context: UsageLogContext, usageData: AIUsageData) {
    return await this.prisma.$transaction(async (tx) => {
      const log = await this.usageLogService.create(
        {
          ...context,
          inputToken: usageData.inputTokens,
          outputToken: usageData.outputTokens,
          thoughtsTokens: usageData.thoughtsTokens,
          totalToken: usageData.totalTokens,
        },
        tx,
      );

      const dailyUsage = await this.usageDailyService.incrementUsage(
        context.userId,
        usageData,
        tx,
      );

      return {
        log,
        dailyUsage,
      };
    });
  }

  async getUsageSummary(userId: string, role: Roles) {
    const policy = await this.usageLimitService.findByRole(role);

    const usage = await this.usageDailyService.getTodayUsage(userId);
    const pendingAccounting = await this.prisma.aiUsageLog.count({
      where: {
        userId,
        quotaDate: usage.date,
        status: { in: ['PENDING', 'UNKNOWN'] },
      },
    });

    const reserved = usage.reservedTokens;
    const remaining = Math.max(
      0,
      policy.dailyTokenLimit - usage.totalToken - reserved,
    );
    const resetAt = new Date(usage.date);
    resetAt.setUTCDate(resetAt.getUTCDate() + 1);

    return {
      userId,
      role,
      date: usage.date,
      isEnabled: policy.isEnabled,
      dailyLimit: policy.dailyTokenLimit,
      consumed: usage.totalToken,
      remaining,
      reserved,
      pendingAccounting,
      resetAt,
      limits: {
        maxInputCharacters: policy.maxInputCharacters,
        maxInputTokens: policy.maxInputTokens,
        maxOutputTokens: policy.maxOutputTokens,
        maxRequestsPerMinute: policy.maxRequestsPerMinute,
      },

      inputTokens: usage.inputToken,
      outputTokens: usage.outputToken,
      thoughtsTokens: usage.thoughtsTokens,

      totalRequests: usage.totalRequests,
      estimatedCost:
        usage.unpricedRequests > 0 || pendingAccounting > 0
          ? null
          : usage.estimatedCost,
      costCurrency: 'USD',

      isLimitReached: remaining === 0,
      canUseAI: policy.isEnabled && remaining > 0,
    };
  }
}
