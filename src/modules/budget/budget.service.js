import { HttpError } from '../../middleware/errors.js';

const unavailable = new Set([
  'P1000', 'P1001', 'P1002', 'P1003', 'P1008', 'P1010', 'P1011', 'P1017',
  'P2024', 'P2028', 'P2034', 'P2037', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT',
  'ENOTFOUND', 'EHOSTUNREACH', 'EAI_AGAIN', 'EPIPE',
]);

// Call only after authentication and validation. Dispatch only after this resolves.
export async function admitRequest(db, { apiKeyId, requestId, startedAt }, logger) {
  const start = performance.now();
  let failure;
  try {
    return await db.$transaction(async tx => {
      const [reserved] = await tx.$queryRaw`
        UPDATE "ApiKey"
        SET "usedRequests" = "usedRequests" + 1, "updatedAt" = clock_timestamp()
        WHERE "id" = ${apiKeyId}::uuid
          AND "isActive" = true
          AND "usedRequests" < "requestLimit"
        RETURNING "id"
      `;
      if (!reserved) {
        // A later admin edit may change this diagnosis, never the admission outcome.
        const key = await tx.apiKey.findUnique({
          where: { id: apiKeyId }, select: { isActive: true },
        });
        if (!key?.isActive) throw new HttpError(401, 'INVALID_API_KEY');
        throw new HttpError(429, 'BUDGET_EXHAUSTED');
      }

      return tx.usageLog.create({
        data: { requestId, apiKeyId: reserved.id, status: 'pending', createdAt: startedAt },
        select: { requestId: true, apiKeyId: true, status: true, createdAt: true },
      });
    }, { isolationLevel: 'ReadCommitted' });
  } catch (error) {
    const sqlState = error.code === 'P2010' ? error.meta?.code : error.code;
    if (error instanceof HttpError) {
      failure = error;
    } else if (unavailable.has(error.code) || /^(08...|53...|57P0[123]|57014|55P03|40P01)$/.test(sqlState)) {
      failure = new HttpError(503, 'DATABASE_UNAVAILABLE');
    } else {
      failure = new HttpError(500, 'INTERNAL_ERROR');
    }
    throw failure;
  } finally {
    logger?.info({
      requestId, apiKeyId, outcome: failure?.code ?? 'ADMITTED',
      latencyMs: Math.round(performance.now() - start),
    }, 'budget admission');
  }
}
