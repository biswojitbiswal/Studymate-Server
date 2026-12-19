import { OmitType } from '@nestjs/mapped-types';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { StudyAssistantDto } from '../../dtos/study-assistant.dto';
import { AIHistoryQueryDto } from '../../conversations/dtos/conversation.dto';

export class AIMessageHistoryQueryDto extends AIHistoryQueryDto {
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc' = 'asc';
}

export class SendAIMessageDto extends OmitType(StudyAssistantDto, [
  'requestId',
] as const) {
  @IsUUID('4')
  requestId!: string;
}
