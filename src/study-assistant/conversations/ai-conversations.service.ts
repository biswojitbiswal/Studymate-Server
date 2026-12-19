import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { retryTransaction } from '../../common/utils/prisma-transaction.util';
import {
  AIHistoryQueryDto,
  CreateAIConversationDto,
  RenameAIConversationDto,
} from './dtos/conversation.dto';

export const conversationSummary = {
  id: true,
  title: true,
  feature: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { messages: true } },
} satisfies Prisma.AIConversationSelect;

export function ownedConversationWhere(
  userId: string,
  id?: string,
): Prisma.AIConversationWhereInput {
  return {
    ...(id ? { id } : {}),
    userId,
    feature: 'STUDY_ASSISTANT',
    OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }],
  };
}

@Injectable()
export class AIConversationsService {
  constructor(private readonly prisma: PrismaService) {}

  async requireOwned(
    userId: string,
    id: string,
    tx: Prisma.TransactionClient = this.prisma,
  ) {
    const conversation = await tx.aIConversation.findFirst({
      where: ownedConversationWhere(userId, id),
    });
    if (!conversation) throw new NotFoundException('Conversation not found.');
    return conversation;
  }

  create(userId: string, dto: CreateAIConversationDto) {
    return this.prisma.aIConversation.create({
      data: {
        userId,
        title: dto.title ?? 'New conversation',
        feature: 'STUDY_ASSISTANT',
      },
      select: conversationSummary,
    });
  }

  async list(userId: string, query: AIHistoryQueryDto) {
    if (query.cursor) await this.requireOwned(userId, query.cursor);
    const rows = await this.prisma.aIConversation.findMany({
      where: ownedConversationWhere(userId),
      select: conversationSummary,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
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

  async get(userId: string, id: string) {
    const conversation = await this.prisma.aIConversation.findFirst({
      where: ownedConversationWhere(userId, id),
      select: conversationSummary,
    });
    if (!conversation) throw new NotFoundException('Conversation not found.');
    return conversation;
  }

  rename(userId: string, id: string, dto: RenameAIConversationDto) {
    return retryTransaction(this.prisma, async (tx) => {
      await this.requireOwned(userId, id, tx);
      return tx.aIConversation.update({
        where: { id },
        data: { title: dto.title },
        select: conversationSummary,
      });
    });
  }

  remove(userId: string, id: string) {
    return retryTransaction(this.prisma, async (tx) => {
      const conversation = await this.requireOwned(userId, id, tx);
      if (conversation.activeRequestId)
        throw new ConflictException(
          'Wait for the current answer before deleting this conversation.',
        );
      await tx.aIConversation.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      // Soft deletion keeps accounting records and idempotency evidence intact.
      return { id, deleted: true };
    });
  }
}
