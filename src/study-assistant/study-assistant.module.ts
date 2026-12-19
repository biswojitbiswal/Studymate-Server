import { Module } from '@nestjs/common';
import { AiModule } from 'ai/ai.module';
import { StudyAssistantService } from './services/study-assistant.service';
import { StudyAssistantController } from './controllers/study-assistant.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { AIConversationsModule } from './conversations/ai-conversations.module';
import { AIMessagesModule } from './messages/ai-messages.module';

@Module({
  imports: [AiModule, PrismaModule, AIConversationsModule, AIMessagesModule],
  controllers: [StudyAssistantController],
  providers: [StudyAssistantService],
})
export class StudyAssistantModule {}
