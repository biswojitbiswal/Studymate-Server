import { IsInt, Max, Min } from 'class-validator';

export class ReconcileAIUsageDto {
  @IsInt()
  @Min(0)
  @Max(2147483647)
  inputTokens!: number;

  @IsInt()
  @Min(0)
  @Max(2147483647)
  outputTokens!: number;

  @IsInt()
  @Min(0)
  @Max(2147483647)
  thoughtsTokens!: number;

  @IsInt()
  @Min(0)
  @Max(2147483647)
  totalTokens!: number;
}
