import { Body, Controller, Param, Post, UseGuards } from '@nestjs/common';
import { Roles as UserRole } from '@prisma/client';
import { GetCurrentUser } from 'common/decorator/get-current-user.decorator';
import { Roles } from 'common/decorator/roles.decorator';
import { AuthGuard } from 'common/guards/auth.guard';
import { RolesGuard } from 'common/guards/roles.guard';
import { StudyAssistantDto } from 'study-assistant/dtos/study-assistant.dto';
import { StudyAssistantService } from 'study-assistant/services/study-assistant.service';
import { ParseMongoIdPipe } from '../../common/pipes/parse-mongo-id.pipe';
import { SendAIMessageDto } from '../messages/dtos/message.dto';

@Controller({
  path: 'study-assistant',
  version: '1',
})
export class StudyAssistantController {
  constructor(private readonly studyAssistantService: StudyAssistantService) {}

  @UseGuards(AuthGuard, RolesGuard)
  @Post('chat')
  @Roles('STUDENT')
  async chat(
    @Body() dto: StudyAssistantDto,
    @GetCurrentUser() user: { id: string; role: UserRole },
  ) {
    return this.studyAssistantService.chat(dto, user);
  }

  @UseGuards(AuthGuard, RolesGuard)
  @Post('conversations/:conversationId/messages')
  @Roles('STUDENT')
  sendMessage(
    @Param('conversationId', ParseMongoIdPipe) conversationId: string,
    @Body() dto: SendAIMessageDto,
    @GetCurrentUser() user: { id: string; role: UserRole },
  ) {
    return this.studyAssistantService.sendMessage(conversationId, dto, user);
  }
}
