// Run after prisma db push, before starting application instances using the new fields.
// Adds physical defaults to pre-existing MongoDB documents; does not overwrite data.
require('dotenv/config');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const defaults = {
    AiUsageDaily: { reservedTokens: 0, unpricedRequests: 0, windowRequests: 0 },
    AiUsageLog: { usageKnown: true, reservedTokens: 0 },
    AIConversation: { nextSequence: 0 },
    // Legacy messages sort by createdAt/id within sequence zero. New turns
    // receive increasing sequence numbers without rewriting old content.
    AIMessage: { sequence: 0, status: 'COMPLETED', updatedAt: '$$NOW' },
  };
  for (const [collection, fields] of Object.entries(defaults)) {
    for (const [field, value] of Object.entries(fields)) {
      const result = await prisma.$runCommandRaw({
        update: collection,
        updates: [
          {
            q: { [field]: { $exists: false } },
            u: [
              {
                $set: {
                  [field]:
                    field === 'unpricedRequests'
                      ? {
                          $cond: [
                            {
                              $and: [
                                { $gt: ['$totalRequests', 0] },
                                { $eq: ['$estimatedCost', 0] },
                              ],
                            },
                            '$totalRequests',
                            0,
                          ],
                        }
                      : value,
                },
              },
            ],
            multi: true,
          },
        ],
      });
      if (
        result.ok !== 1 ||
        result.writeErrors?.length ||
        result.writeConcernError
      ) {
        throw new Error('AI usage backfill was not acknowledged.');
      }
    }
  }
  console.log('AI usage defaults prepared. Existing policies were preserved.');
}
main()
  .catch(() => {
    console.error(
      'AI usage preparation failed. Check database connectivity and permissions.',
    );
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
