import {
  Body,
  Controller,
  HttpException,
  Logger,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { Roles as UserRole } from '@prisma/client';
import { GetCurrentUser } from 'common/decorator/get-current-user.decorator';
import { Roles } from 'common/decorator/roles.decorator';
import { AuthGuard } from 'common/guards/auth.guard';
import { RolesGuard } from 'common/guards/roles.guard';
import { StudyAssistantDto } from 'study-assistant/dtos/study-assistant.dto';
import { StudyAssistantService } from 'study-assistant/services/study-assistant.service';
import { ParseMongoIdPipe } from '../../common/pipes/parse-mongo-id.pipe';
import { SendAIMessageDto } from '../messages/dtos/message.dto';
import { createAIStreamResponse } from '../messages/ai-stream-response';

@Controller({
  path: 'study-assistant',
  version: '1',
})
export class StudyAssistantController {
  private readonly logger = new Logger(StudyAssistantController.name);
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

  @UseGuards(AuthGuard, RolesGuard)
  @Post('conversations/:conversationId/messages/stream')
  @Roles('STUDENT')
  async streamMessage(
    @Param('conversationId', ParseMongoIdPipe) conversationId: string,
    @Body() dto: SendAIMessageDto,
    @GetCurrentUser() user: { id: string; role: UserRole },
    @Res() response: Response,
  ) {
    const stream = createAIStreamResponse(response);
    try {
      const reply = await this.studyAssistantService.sendMessage(
        conversationId,
        dto,
        user,
        {
          onStart: () => {
            stream.start();
            stream.send('start', { conversationId, requestId: dto.requestId });
          },
          onDelta: (text) =>
            stream.send('delta', {
              text,
              conversationId,
              requestId: dto.requestId,
            }),
        },
      );
      stream.send('complete', reply);
    } catch (error) {
      // Auth/ownership/duplicate errors before streaming retain normal HTTP status.
      if (!response.headersSent && !response.destroyed) throw error;
      const status = error instanceof HttpException ? error.getStatus() : 503;
      this.logger.warn(
        `AI stream failed requestId=${dto.requestId} status=${status}`,
      );
      const details =
        error instanceof HttpException ? error.getResponse() : undefined;
      const message =
        typeof details === 'string'
          ? details
          : details && typeof details === 'object'
            ? (details as { message?: unknown }).message
            : 'The answer could not be confirmed. Retry with the same requestId.';
      stream.send('error', {
        message,
        status,
        conversationId,
        requestId: dto.requestId,
      });
    } finally {
      stream.end();
    }
  }
}
