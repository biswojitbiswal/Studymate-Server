import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { AIUsageModule } from '../../ai/usage/ai-usage.module';
import { AIConversationsModule } from '../conversations/ai-conversations.module';
import { AIMessagesController } from './ai-messages.controller';
import { AIMessagesService } from './ai-messages.service';

@Module({
  imports: [PrismaModule, AIUsageModule, AIConversationsModule],
  controllers: [AIMessagesController],
  providers: [AIMessagesService],
  exports: [AIMessagesService],
})
export class AIMessagesModule {}
