import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AIMessage, Prisma } from '@prisma/client';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { retryTransaction } from '../../common/utils/prisma-transaction.util';
import { AiMessage } from '../../ai/contracts/ai-request.interface';
import { AiResponse } from '../../ai/contracts/ai-response.interface';
import { AIExecutionService } from '../../ai/usage/ai-execution.service';
import { isValidUsage } from '../../ai/usage/usage-validation';
import { AIConversationsService } from '../conversations/ai-conversations.service';
import { AIMessageHistoryQueryDto, SendAIMessageDto } from './dtos/message.dto';

export interface AITurn {
  userId: string;
  conversationId: string;
  requestId: string;
  userMessage: AIMessage;
  assistantMessage: AIMessage;
  created: boolean;
}

const TURN_TIMEOUT_MS = 15 * 60_000;
const messageOrder = [
  { sequence: 'asc' },
  { createdAt: 'asc' },
  { id: 'asc' },
] satisfies Prisma.AIMessageOrderByWithRelationInput[];

@Injectable()
export class AIMessagesService {
  private readonly logger = new Logger(AIMessagesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly conversations: AIConversationsService,
    private readonly executions: AIExecutionService,
  ) {}

  async list(
    userId: string,
    conversationId: string,
    query: AIMessageHistoryQueryDto,
  ) {
    await this.conversations.requireOwned(userId, conversationId);
    if (query.cursor) await this.get(userId, conversationId, query.cursor);
    const rows = await this.prisma.aIMessage.findMany({
      where: { conversationId },
      orderBy:
        query.order === 'desc'
          ? [{ sequence: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }]
          : messageOrder,
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > query.limit;
    const data = rows.slice(0, query.limit);
    return {
      data,
      meta: {
        limit: query.limit,
        hasMore,
        nextCursor: hasMore ? data.at(-1)!.id : null,
      },
    };
  }

  async get(userId: string, conversationId: string, messageId: string) {
    await this.conversations.requireOwned(userId, conversationId);
    const message = await this.prisma.aIMessage.findFirst({
      where: { id: messageId, conversationId },
    });
    if (!message) throw new NotFoundException('Message not found.');
    return message;
  }

  private async findTurn(
    userId: string,
    conversationId: string,
    requestId: string,
    tx: Prisma.TransactionClient,
  ): Promise<AITurn | null> {
    const userMessage = await tx.aIMessage.findFirst({
      where: { conversationId, requestId, role: 'USER' },
    });
    if (!userMessage) return null;
    const assistantMessage = await tx.aIMessage.findFirst({
      where: {
        conversationId,
        requestId,
        role: 'ASSISTANT',
        sequence: userMessage.sequence + 1,
      },
    });
    if (!assistantMessage)
      throw new ConflictException(
        'The message request is incomplete. Please retry later.',
      );
    return {
      userId,
      conversationId,
      requestId,
      userMessage,
      assistantMessage,
      created: false,
    };
  }

  async getTurn(userId: string, conversationId: string, requestId: string) {
    conversationId = (
      await this.conversations.requireOwned(userId, conversationId)
    ).id;
    const turn = await this.findTurn(
      userId,
      conversationId,
      requestId,
      this.prisma,
    );
    if (!turn) throw new NotFoundException('Message request not found.');
    return turn;
  }

  async openTurn(
    userId: string,
    conversationId: string,
    dto: SendAIMessageDto,
  ): Promise<AITurn> {
    const current = await this.conversations.requireOwned(
      userId,
      conversationId,
    );
    conversationId = current.id;
    if (
      current.activeRequestId &&
      current.activeUntil &&
      current.activeUntil.getTime() < Date.now()
    ) {
      await this.recoverTurn(
        await this.getTurn(userId, conversationId, current.activeRequestId),
      );
    }
    return retryTransaction(this.prisma, async (tx) => {
      const conversation = await this.conversations.requireOwned(
        userId,
        conversationId,
        tx,
      );
      // Request IDs are per user across all AI features/conversations.
      const execution = await tx.aIExecution.findUnique({
        where: { userId_requestId: { userId, requestId: dto.requestId } },
      });
      if (execution && execution.conversationId !== conversationId)
        throw new ConflictException(
          'This requestId belongs to a different AI request.',
        );
      const existing = await this.findTurn(
        userId,
        conversationId,
        dto.requestId,
        tx,
      );
      if (existing) {
        if (existing.userMessage.content !== dto.message)
          throw new ConflictException(
            'This requestId was already used for a different question.',
          );
        return existing;
      }
      if (conversation.activeRequestId)
        throw new ConflictException(
          'Wait for the current answer before sending another question in this conversation.',
        );
      const nextSequence = conversation.nextSequence + 2;
      // A shared conversation write serializes turn creation across instances.
      await tx.aIConversation.update({
        where: { id: conversationId },
        data: {
          nextSequence,
          activeRequestId: dto.requestId,
          activeUntil: new Date(Date.now() + TURN_TIMEOUT_MS),
        },
      });
      const userMessage = await tx.aIMessage.create({
        data: {
          conversationId,
          requestId: dto.requestId,
          role: 'USER',
          content: dto.message,
          sequence: nextSequence - 1,
          status: 'PENDING',
        },
      });
      const assistantMessage = await tx.aIMessage.create({
        data: {
          conversationId,
          requestId: dto.requestId,
          role: 'ASSISTANT',
          content: '',
          sequence: nextSequence,
          status: 'PENDING',
        },
      });
      return {
        userId,
        conversationId,
        requestId: dto.requestId,
        userMessage,
        assistantMessage,
        created: true,
      };
    });
  }

  async getContext(turn: AITurn): Promise<AiMessage[]> {
    await this.conversations.requireOwned(turn.userId, turn.conversationId);
    const rows = await this.prisma.aIMessage.findMany({
      where: {
        conversationId: turn.conversationId,
        sequence: { lt: turn.userMessage.sequence },
        status: 'COMPLETED',
        role: { in: ['USER', 'ASSISTANT'] },
      },
      orderBy: [{ sequence: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: 40,
    });
    const ordered = rows.reverse();
    const messages: AiMessage[] = [];
    // Only complete user/assistant pairs become context. Pending, failed and
    // uncertain turns remain visible in history but never enter the prompt.
    for (let index = 0; index < ordered.length - 1; index++) {
      const question = ordered[index];
      const answer = ordered[index + 1];
      if (
        question.role === 'USER' &&
        answer.role === 'ASSISTANT' &&
        question.requestId === answer.requestId &&
        answer.content.trim()
      ) {
        messages.push(
          { role: 'user', content: question.content },
          { role: 'assistant', content: answer.content },
        );
        index++;
      }
    }
    return messages;
  }

  async completeTurn(turn: AITurn, response: AiResponse): Promise<AITurn> {
    return retryTransaction(this.prisma, async (tx) => {
      const conversation = await this.conversations.requireOwned(
        turn.userId,
        turn.conversationId,
        tx,
      );
      const current = await this.findTurn(
        turn.userId,
        turn.conversationId,
        turn.requestId,
        tx,
      );
      if (!current) throw new NotFoundException('Message request not found.');
      if (current.assistantMessage.status === 'COMPLETED') return current;
      const userMessage = await tx.aIMessage.update({
        where: { id: current.userMessage.id },
        data: { status: 'COMPLETED', failureStatus: null },
      });
      const assistantMessage = await tx.aIMessage.update({
        where: { id: current.assistantMessage.id },
        data: {
          content: response.content,
          outcome: response.outcome,
          status: 'COMPLETED',
          failureStatus: null,
        },
      });
      await tx.aIConversation.update({
        where: { id: turn.conversationId },
        data: {
          // Never release a newer turn's lock while recovering an older answer.
          ...(conversation.activeRequestId === turn.requestId
            ? { activeRequestId: null, activeUntil: null }
            : {}),
          updatedAt: new Date(),
        },
      });
      return { ...current, userMessage, assistantMessage };
    });
  }

  private async setFailure(
    turn: AITurn,
    failureStatus: number,
    uncertain: boolean,
  ) {
    return retryTransaction(this.prisma, async (tx) => {
      const conversation = await this.conversations.requireOwned(
        turn.userId,
        turn.conversationId,
        tx,
      );
      const current = await this.findTurn(
        turn.userId,
        turn.conversationId,
        turn.requestId,
        tx,
      );
      if (!current || current.assistantMessage.status === 'COMPLETED') return;
      await tx.aIMessage.updateMany({
        where: {
          id: { in: [current.userMessage.id, current.assistantMessage.id] },
          status: { not: 'COMPLETED' },
        },
        data: { status: uncertain ? 'UNKNOWN' : 'FAILED', failureStatus },
      });
      if (conversation.activeRequestId === turn.requestId) {
        await tx.aIConversation.update({
          where: { id: conversation.id },
          data: { activeRequestId: null, activeUntil: null },
        });
      }
    });
  }

  async handleFailure(turn: AITurn, failureStatus: number) {
    const execution = await this.executions.find(turn.userId, turn.requestId);
    if (
      execution &&
      (execution.conversationId !== turn.conversationId ||
        execution.messageId !== turn.assistantMessage.id)
    ) {
      await this.setFailure(turn, 409, false);
      return;
    }
    // A concurrent request may still be generating, or the answer may be saved
    // while accounting/message persistence is pending. Recovery owns that work.
    if (
      execution &&
      ['STARTED', 'RECEIVED', 'COMPLETED'].includes(execution.status)
    )
      return;
    await this.setFailure(turn, failureStatus, execution?.status === 'UNKNOWN');
  }

  async hasExecution(turn: AITurn) {
    return !!(await this.executions.find(turn.userId, turn.requestId));
  }

  async recoverTurn(turn: AITurn): Promise<AITurn> {
    if (turn.assistantMessage.status === 'COMPLETED') return turn;
    const execution = await this.executions.find(turn.userId, turn.requestId);
    if (
      execution &&
      (execution.conversationId !== turn.conversationId ||
        execution.messageId !== turn.assistantMessage.id)
    ) {
      await this.setFailure(turn, 409, false);
      return this.getTurn(turn.userId, turn.conversationId, turn.requestId);
    }
    if (execution?.response) {
      const response = await this.executions.finalize(execution.id);
      if (
        isValidUsage(response.usage) &&
        response.content.trim() &&
        ['success', 'truncated'].includes(response.outcome)
      ) {
        return this.completeTurn(turn, response);
      }
      await this.setFailure(
        turn,
        response.outcome === 'blocked' ? 422 : 502,
        !isValidUsage(response.usage),
      );
    } else if (execution && ['FAILED', 'UNKNOWN'].includes(execution.status)) {
      await this.setFailure(
        turn,
        execution.failureStatus ?? 503,
        execution.status === 'UNKNOWN',
      );
    } else {
      const startedAt = execution?.updatedAt ?? turn.assistantMessage.createdAt;
      if (startedAt.getTime() < Date.now() - TURN_TIMEOUT_MS)
        await this.setFailure(turn, 503, !!execution);
    }
    return this.getTurn(turn.userId, turn.conversationId, turn.requestId);
  }

  toReply(turn: AITurn) {
    return {
      conversationId: turn.conversationId,
      requestId: turn.requestId,
      userMessage: turn.userMessage,
      assistantMessage: turn.assistantMessage,
    };
  }

  @Cron('*/1 * * * *')
  async recoverPendingMessages() {
    const pending = await this.prisma.aIMessage.findMany({
      where: {
        role: 'ASSISTANT',
        status: { in: ['PENDING', 'UNKNOWN'] },
        updatedAt: { lt: new Date(Date.now() - 60_000) },
        conversation: {
          is: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
        },
      },
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      take: 100,
      include: { conversation: { select: { userId: true } } },
    });
    for (const message of pending) {
      if (!message.requestId) continue;
      try {
        await this.recoverTurn(
          await this.getTurn(
            message.conversation.userId,
            message.conversationId,
            message.requestId,
          ),
        );
        // Rotate unresolved work so one old unknown request cannot starve others.
        await this.prisma.aIMessage.updateMany({
          where: { id: message.id, status: { in: ['PENDING', 'UNKNOWN'] } },
          data: { updatedAt: new Date() },
        });
      } catch {
        this.logger.error(`Message recovery pending for ${message.id}`);
      }
    }
  }
}
