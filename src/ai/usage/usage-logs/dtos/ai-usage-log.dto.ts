import {
  IsEnum,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';

import {
  AIFeature,
  AIUsageStatus,
} from '@prisma/client';

export class CreateAIUsageLogDto {
  @IsMongoId()
  userId!: string;

  @IsOptional()
  @IsMongoId()
  conversationId?: string;

  @IsOptional()
  @IsMongoId()
  messageId?: string;

  @IsEnum(AIFeature)
  feature!: AIFeature;

  @IsString()
  provider!: string;

  @IsString()
  model!: string;

  @IsInt()
  @Min(0)
  inputToken!: number;

  @IsInt()
  @Min(0)
  outputToken!: number;

  @IsInt()
  @Min(0)
  thoughtsTokens!: number;

  @IsInt()
  @Min(0)
  totalToken!: number;

  @IsEnum(AIUsageStatus)
  status!: AIUsageStatus;
}