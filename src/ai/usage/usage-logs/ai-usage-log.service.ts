import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "prisma/prisma.service";
import { CreateAIUsageLogDto } from "./dtos/ai-usage-log.dto";
import { Prisma } from "@prisma/client";

@Injectable()
export class AIUsageLogService {
  constructor(
    private readonly prisma: PrismaService
  ) { }

  private validatePagination(page: number, limit: number) {
    if (
      !Number.isInteger(page) ||
      !Number.isInteger(limit) ||
      page < 1 ||
      limit < 1 ||
      limit > 100
    ) {
      throw new BadRequestException('Invalid pagination parameters');
    }
  }

  async create(dto: CreateAIUsageLogDto, tx: Prisma.TransactionClient = this.prisma,) {
    const {
      inputToken,
      outputToken,
      thoughtsTokens,
      totalToken,
      ...rest
    } = dto;

    const tokenValues = [
      inputToken,
      outputToken,
      thoughtsTokens,
      totalToken,
    ];

    if (
      tokenValues.some(
        (value) => !Number.isInteger(value) || value < 0,
      )
    ) {
      throw new BadRequestException('Invalid token usage values');
    }

    return await tx.aiUsageLog.create({
      data: {
        ...rest,
        inputToken,
        outputToken,
        thoughtsTokens,
        totalToken,
      },
    });
  }

  async findByUser(userId: string, page = 1, limit = 20) {
    this.validatePagination(page, limit);

    const skip = (page - 1) * limit;

    const [logs, total] = await Promise.all([
      this.prisma.aiUsageLog.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),

      this.prisma.aiUsageLog.count({
        where: { userId },
      }),
    ]);

    return {
      logs,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async findByConversation(
    conversationId: string,
    page = 1,
    limit = 20,
  ) {
    this.validatePagination(page, limit);

    const skip = (page - 1) * limit;

    const [logs, total] = await Promise.all([
      this.prisma.aiUsageLog.findMany({
        where: { conversationId },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),

      this.prisma.aiUsageLog.count({
        where: { conversationId },
      }),
    ]);

    return {
      logs,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async findById(id: string) {
    const log = await this.prisma.aiUsageLog.findUnique({
      where: { id },
    });

    if (!log) {
      throw new NotFoundException('AI usage log not found');
    }

    return log;
  }

  async findAll(page = 1, limit = 20) {
    this.validatePagination(page, limit);

    const skip = (page - 1) * limit;

    const [logs, total] = await Promise.all([
      this.prisma.aiUsageLog.findMany({
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),

      this.prisma.aiUsageLog.count(),
    ]);

    return {
      logs,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }
}