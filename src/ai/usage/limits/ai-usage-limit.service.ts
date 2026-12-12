import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'prisma/prisma.service';
import {
  CreateAIUsageLimitDto,
  UpdateAIUsageLimitDto,
} from './dtos/ai-usage-limit.dto';
import { Prisma, Roles } from '@prisma/client';

@Injectable()
export class AIUsageLimitService {
  constructor(private readonly prisma: PrismaService) {}

  // 1. Create usage policy
  async create(dto: CreateAIUsageLimitDto) {
    try {
      return await this.prisma.aIUsageLimit.create({
        data: dto,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'Usage policy already exists for this role',
        );
      }

      throw error;
    }
  }

  // 2. Get all usage policies
  async findAll() {
    return this.prisma.aIUsageLimit.findMany({
      orderBy: {
        createdAt: 'desc',
      },
    });
  }

  // 3. Get usage policy by role
  async findByRole(role: Roles, tx: Prisma.TransactionClient = this.prisma) {
    const usageLimit = await tx.aIUsageLimit.findUnique({
      where: {
        role,
      },
    });

    if (!usageLimit) {
      throw new NotFoundException(`Usage policy not found for role: ${role}`);
    }

    return usageLimit;
  }

  async findEnabledByRole(
    role: Roles,
    tx: Prisma.TransactionClient = this.prisma,
  ) {
    let policy;
    try {
      policy = await this.findByRole(role, tx);
    } catch (error) {
      if (error instanceof NotFoundException)
        throw new ForbiddenException(
          'AI usage policy is not configured for your role.',
        );
      throw error;
    }
    if (!policy.isEnabled)
      throw new ForbiddenException('AI access is disabled for your role.');
    return policy;
  }

  // 4. Update usage policy
  async update(role: Roles, dto: UpdateAIUsageLimitDto) {
    if (Object.keys(dto).length === 0) {
      throw new BadRequestException('At least one field is required to update');
    }

    await this.findByRole(role);

    return this.prisma.aIUsageLimit.update({
      where: {
        role,
      },
      data: dto,
    });
  }

  async toggleStatus(role: Roles, isEnabled: boolean) {
    await this.findByRole(role);

    return this.prisma.aIUsageLimit.update({
      where: {
        role,
      },
      data: {
        isEnabled,
      },
    });
  }
}
