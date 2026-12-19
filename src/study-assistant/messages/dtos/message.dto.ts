import { OmitType } from '@nestjs/mapped-types';
import { IsUUID } from 'class-validator';
import { StudyAssistantDto } from '../../dtos/study-assistant.dto';

export class SendAIMessageDto extends OmitType(StudyAssistantDto, [
  'requestId',
] as const) {
  @IsUUID('4')
  requestId!: string;
}
