import { Module } from '@nestjs/common';
import { AiModule } from 'ai/ai.module';
import { StudyAssistantService } from './services/study-assistant.service';
import { StudyAssistantController } from './controllers/study-assistant.controller';
import { PrismaModule } from '../prisma/prisma.module';

@Module({
  imports: [AiModule, PrismaModule],
  controllers: [StudyAssistantController],
  providers: [StudyAssistantService],
})
export class StudyAssistantModule {}
