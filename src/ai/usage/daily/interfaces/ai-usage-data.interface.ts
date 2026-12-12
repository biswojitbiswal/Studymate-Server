import { AiUsage } from '../../../contracts/ai-response.interface';

export interface AIUsageData extends AiUsage {
  estimatedCost?: number;
}
