import { IsBoolean, IsEnum, IsInt, Max, Min } from 'class-validator';
import { Roles } from '@prisma/client';
import { OmitType, PartialType } from '@nestjs/mapped-types';

export class CreateAIUsageLimitDto {
  @IsEnum(Roles)
  role!: Roles;

  @IsInt()
  @Min(1)
  @Max(2147483647)
  maxInputCharacters!: number;

  @IsInt()
  @Min(1)
  @Max(2147483647)
  maxInputTokens!: number;

  @IsInt()
  @Min(1)
  @Max(2147483647)
  maxOutputTokens!: number;

  @IsInt()
  @Min(1)
  @Max(2147483647)
  dailyTokenLimit!: number;

  @IsInt()
  @Min(1)
  @Max(2147483647)
  maxRequestsPerMinute!: number;
}

export class UpdateAIUsageLimitDto extends PartialType(
  OmitType(CreateAIUsageLimitDto, ['role'] as const),
) {}

export class UpdateAIUsageLimitStatusDto {
  @IsBoolean()
  isEnabled!: boolean;
}
