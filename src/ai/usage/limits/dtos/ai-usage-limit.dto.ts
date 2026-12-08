import { IsBoolean, IsEnum, IsInt, Min } from 'class-validator';
import { Roles } from '@prisma/client';
import { PartialType } from '@nestjs/mapped-types';

export class CreateAIUsageLimitDto {
    @IsEnum(Roles)
    role!: Roles;

    @IsInt()
    @Min(1)
    maxInputCharacters!: number;

    @IsInt()
    @Min(1)
    maxInputTokens!: number;

    @IsInt()
    @Min(1)
    maxOutputTokens!: number;

    @IsInt()
    @Min(1)
    dailyTokenLimit!: number;

    @IsInt()
    @Min(1)
    maxRequestsPerMinute!: number;
}


export class UpdateAIUsageLimitDto extends PartialType(
    CreateAIUsageLimitDto,
) { }


export class UpdateAIUsageLimitStatusDto {
    @IsBoolean()
    isEnabled!: boolean;
}