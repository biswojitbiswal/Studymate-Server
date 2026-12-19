import { Prisma, PrismaClient } from '@prisma/client';

// Only database work belongs in this callback. Never put an external AI call
// in a retried transaction. Reads on retry make committed writes idempotent.
export async function retryTransaction<T>(
  prisma: PrismaClient,
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(operation);
    } catch (error) {
      const code =
        error instanceof Prisma.PrismaClientKnownRequestError
          ? error.code
          : undefined;
      if (
        attempt >= 3 ||
        ![
          'P2034',
          'P2002',
          'P1001',
          'P1002',
          'P1008',
          'P1017',
          'P2024',
          'P2028',
        ].includes(code ?? '')
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1)));
    }
  }
}
