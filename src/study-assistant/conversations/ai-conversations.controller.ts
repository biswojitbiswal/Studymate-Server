import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Roles } from '../../common/decorator/roles.decorator';
import { GetCurrentUserId } from '../../common/decorator/get-current-user-id.decorator';
import { AuthGuard } from '../../common/guards/auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ParseMongoIdPipe } from '../../common/pipes/parse-mongo-id.pipe';
import { AIConversationsService } from './ai-conversations.service';
import {
  AIHistoryQueryDto,
  CreateAIConversationDto,
  RenameAIConversationDto,
} from './dtos/conversation.dto';

@Controller({ path: 'study-assistant/conversations', version: '1' })
@UseGuards(AuthGuard, RolesGuard)
@Roles('STUDENT')
export class AIConversationsController {
  constructor(private readonly conversations: AIConversationsService) {}

  @Post()
  create(
    @GetCurrentUserId() userId: string,
    @Body() dto: CreateAIConversationDto,
  ) {
    return this.conversations.create(userId, dto);
  }

  @Get()
  list(@GetCurrentUserId() userId: string, @Query() query: AIHistoryQueryDto) {
    return this.conversations.list(userId, query);
  }

  @Get(':id')
  get(
    @GetCurrentUserId() userId: string,
    @Param('id', ParseMongoIdPipe) id: string,
  ) {
    return this.conversations.get(userId, id);
  }

  @Patch(':id')
  rename(
    @GetCurrentUserId() userId: string,
    @Param('id', ParseMongoIdPipe) id: string,
    @Body() dto: RenameAIConversationDto,
  ) {
    return this.conversations.rename(userId, id, dto);
  }

  @Delete(':id')
  remove(
    @GetCurrentUserId() userId: string,
    @Param('id', ParseMongoIdPipe) id: string,
  ) {
    return this.conversations.remove(userId, id);
  }
}
