import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { AIConversationsController } from './ai-conversations.controller';
import { AIConversationsService } from './ai-conversations.service';

@Module({
  imports: [PrismaModule],
  controllers: [AIConversationsController],
  providers: [AIConversationsService],
  exports: [AIConversationsService],
})
export class AIConversationsModule {}
