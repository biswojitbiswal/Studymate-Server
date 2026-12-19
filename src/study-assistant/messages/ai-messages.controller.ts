import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { Roles } from '../../common/decorator/roles.decorator';
import { GetCurrentUserId } from '../../common/decorator/get-current-user-id.decorator';
import { AuthGuard } from '../../common/guards/auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ParseMongoIdPipe } from '../../common/pipes/parse-mongo-id.pipe';
import { AIHistoryQueryDto } from '../conversations/dtos/conversation.dto';
import { AIMessagesService } from './ai-messages.service';

@Controller({
  path: 'study-assistant/conversations/:conversationId/messages',
  version: '1',
})
@UseGuards(AuthGuard, RolesGuard)
@Roles('STUDENT')
export class AIMessagesController {
  constructor(private readonly messages: AIMessagesService) {}

  @Get()
  list(
    @GetCurrentUserId() userId: string,
    @Param('conversationId', ParseMongoIdPipe) conversationId: string,
    @Query() query: AIHistoryQueryDto,
  ) {
    return this.messages.list(userId, conversationId, query);
  }

  @Get(':messageId')
  get(
    @GetCurrentUserId() userId: string,
    @Param('conversationId', ParseMongoIdPipe) conversationId: string,
    @Param('messageId', ParseMongoIdPipe) messageId: string,
  ) {
    return this.messages.get(userId, conversationId, messageId);
  }
}
