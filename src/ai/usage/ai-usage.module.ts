import { Module } from '@nestjs/common';
import { AIUsageController } from './ai-usage.controller';
import { AIUsageLimitService } from './limits/ai-usage-limit.service';
import { AIUsageLogService } from './usage-logs/ai-usage-log.service';
import { AIUsageDailyService } from './daily/ai-usage-daily.service';
import { PrismaModule } from '../../prisma/prisma.module';
import { AIUsageService } from './ai-usage.service';
import { AIExecutionService } from './ai-execution.service';
import { AIActivityService } from './ai-activity.service';
import { AIAdminUsageService } from './ai-admin-usage.service';

@Module({
  imports: [PrismaModule],

  controllers: [AIUsageController],

  providers: [
    AIAdminUsageService,
    AIActivityService,
    AIUsageLimitService,
    AIUsageLogService,
    AIUsageDailyService,
    AIUsageService,
    AIExecutionService,
  ],

  exports: [
    AIUsageLimitService,
    AIUsageLogService,
    AIUsageDailyService,
    AIUsageService,
    AIExecutionService,
  ],
})
export class AIUsageModule {}
