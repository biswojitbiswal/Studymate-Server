import { AIFeature, Roles } from '@prisma/client';

export interface AiExecutionContext {
  userId: string;
  role: Roles;
  feature: AIFeature;
  requestId: string;
  // Original validated feature input, before adding mutable profiles or server
  // prompts. Construct this server-side and include all client-selected options.
  idempotencyInput?: string;
  conversationId?: string;
  messageId?: string;
  // Only server-loaded complete user/assistant pairs may be trimmed.
  trimHistory?: boolean;
}
