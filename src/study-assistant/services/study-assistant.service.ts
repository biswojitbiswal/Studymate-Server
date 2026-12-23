import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Roles } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AiService } from '../../ai/application/ai.service';
import { PrismaService } from '../../prisma/prisma.service';
import { StudyAssistantDto } from '../dtos/study-assistant.dto';
import { STUDY_ASSISTANT_SYSTEM_PROMPT } from '../prompts/study-assistant.prompt';
import { AIMessagesService, AITurn } from '../messages/ai-messages.service';
import { SendAIMessageDto } from '../messages/dtos/message.dto';

@Injectable()
export class StudyAssistantService {
  private readonly logger = new Logger(StudyAssistantService.name);
  constructor(
    private readonly aiService: AiService,
    private readonly prisma: PrismaService,
    private readonly messages: AIMessagesService,
  ) {}

  async chat(
    dto: StudyAssistantDto,
    user: { id: string; role: Roles },
    turn?: AITurn,
    onDelta?: (text: string) => void,
  ) {
    if (user.role !== Roles.STUDENT)
      throw new ForbiddenException(
        'Study assistant is currently available to students.',
      );
    const student = await this.prisma.student.findUnique({
      where: { userId: user.id },
      select: {
        level: { select: { name: true } },
        board: { select: { name: true } },
        preferredLanguage: { select: { name: true } },
        goals: true,
        studentSubjects: {
          take: 20,
          orderBy: { subjectId: 'asc' },
          select: { subject: { select: { name: true } } },
        },
      },
    });
    // Profile text is data, not instructions. Only educational details leave
    // the application. Missing fields do not prevent a student asking for help.
    const learningProfile = {
      audience: 'student',
      academicLevel: student?.level?.name ?? null,
      board: student?.board?.name ?? null,
      preferredLanguage: student?.preferredLanguage?.name ?? null,
      subjects:
        student?.studentSubjects.map(({ subject }) => subject.name) ?? [],
      goals:
        student?.goals.slice(0, 10).map((goal) => goal.slice(0, 300)) ?? [],
    };
    const history = turn ? await this.messages.getContext(turn) : [];
    return this.aiService.generateText(
      {
        messages: [
          ...history,
          {
            role: 'user',
            content: JSON.stringify({
              studentLearningProfile: learningProfile,
              question: dto.message,
            }),
          },
        ],
        systemInstruction: STUDY_ASSISTANT_SYSTEM_PROMPT,
        temperature: 0.7,
        maxOutputTokens: 1000,
      },
      {
        userId: user.id,
        role: user.role,
        feature: 'STUDY_ASSISTANT',
        requestId: dto.requestId ?? randomUUID(),
        idempotencyInput: dto.message,
        ...(turn
          ? {
              conversationId: turn.conversationId,
              messageId: turn.assistantMessage.id,
              trimHistory: true,
            }
          : {}),
      },
      onDelta,
    );
  }

  async sendMessage(
    conversationId: string,
    dto: SendAIMessageDto,
    user: { id: string; role: Roles },
    stream?: { onStart: () => void; onDelta: (text: string) => void },
  ) {
    if (user.role !== Roles.STUDENT)
      throw new ForbiddenException(
        'Study assistant is currently available to students.',
      );
    let turn: AITurn | undefined;
    try {
      turn = await this.messages.openTurn(user.id, conversationId, dto);
      if (!turn.created) {
        turn = await this.messages.recoverTurn(turn);
        if (turn.assistantMessage.status === 'COMPLETED')
          return this.messages.toReply(turn);
        if (['FAILED', 'UNKNOWN'].includes(turn.assistantMessage.status)) {
          throw new HttpException(
            {
              message:
                turn.assistantMessage.status === 'UNKNOWN'
                  ? 'This answer could not be confirmed yet. Retry with the same requestId.'
                  : 'This question could not be completed. Use a new requestId for a new attempt.',
              conversationId,
              requestId: dto.requestId,
            },
            turn.assistantMessage.failureStatus ?? 503,
          );
        }
        if (await this.messages.hasExecution(turn))
          throw new ConflictException({
            message:
              'This question is still being processed. Retry with the same requestId.',
            conversationId,
            requestId: dto.requestId,
          });
      }
      stream?.onStart();
      const response = await this.chat(dto, user, turn, stream?.onDelta);
      return this.messages.toReply(
        await this.messages.completeTurn(turn, response),
      );
    } catch (error) {
      const status = error instanceof HttpException ? error.getStatus() : 503;
      if (turn) {
        try {
          await this.messages.handleFailure(turn, status);
        } catch {
          this.logger.error(
            `Message persistence pending for ${turn.assistantMessage.id}`,
          );
        }
      }
      const details =
        error instanceof HttpException ? error.getResponse() : undefined;
      const message =
        typeof details === 'string'
          ? details
          : details && typeof details === 'object'
            ? (details as { message?: unknown }).message
            : 'The answer could not be completed. Retry with the same requestId.';
      throw new HttpException(
        { message, conversationId, requestId: dto.requestId },
        status,
      );
    }
  }
}
