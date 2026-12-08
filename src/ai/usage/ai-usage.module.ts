import { Module } from '@nestjs/common';
import { AIUsageController } from './ai-usage.controller';
import { AIUsageLimitService } from './limits/ai-usage-limit.service';
import { AIUsageLogService } from './logs/ai-usage-log.service';
import { AIUsageDailyService } from './daily/ai-usage-daily.service';
import { PrismaModule } from '../../prisma/prisma.module';


@Module({
  imports: [
    PrismaModule,
  ],

  controllers: [
    AIUsageController,
  ],

  providers: [
    AIUsageLimitService,
    AIUsageLogService,
    AIUsageDailyService,
  ],

  exports: [
    AIUsageLimitService,
    AIUsageLogService,
    AIUsageDailyService,
  ],
})
export class AIUsageModule {}