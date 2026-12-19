import { HttpError } from '../../middleware/errors.js';

// Each history entry has at most two attempts. Sum in exact 10^-10 USD units.
function requestSpend(attempts) {
  let known = 0n;
  let unknownCostAttempts = 0;
  for (const { estimatedCost } of attempts) {
    if (estimatedCost == null) unknownCostAttempts++;
    else known += BigInt(estimatedCost.toFixed(10).replace('.', ''));
  }
  const digits = String(known).padStart(11, '0');
  return { knownEstimatedCost: digits.slice(0, -10) + '.' + digits.slice(-10), unknownCostAttempts };
}

function counts(groups) {
  const result = { total: 0, succeeded: 0, failed: 0, pending: 0 };
  for (const group of groups) {
    result[group.status] = group._count._all;
    result.total += group._count._all;
  }
  return result;
}

async function summary(tx, apiKeyId, { limit, after }) {
  const key = await tx.apiKey.findUnique({
    where: { id: apiKeyId },
    select: { id: true, name: true, keyPrefix: true, isActive: true, requestLimit: true, usedRequests: true },
  });
  if (!key) throw new HttpError(404, 'KEY_NOT_FOUND');
  const logicalRequests = counts(await tx.usageLog.groupBy({
    by: ['status'], where: { apiKeyId }, _count: { _all: true },
  }));
  const providerAttempts = counts(await tx.providerAttempt.groupBy({
    by: ['status'], where: { request: { apiKeyId } }, _count: { _all: true },
  }));
  // Sum stored USD estimates across all outcomes, never reprice old attempts.
  const [totals] = await tx.$queryRaw`
    SELECT sum(a."inputTokens") AS "inputTokens", sum(a."outputTokens") AS "outputTokens",
           sum(a."thinkingTokens") AS "thinkingTokens", sum(a."cachedInputTokens") AS "cachedInputTokens",
           sum(a."totalTokens") AS "totalTokens", sum(a."estimatedCost") AS cost,
           count(*) FILTER (WHERE a."estimatedCost" IS NULL) AS unknown,
           count(*) FILTER (WHERE a."inputTokens" IS NULL OR a."outputTokens" IS NULL
             OR a."thinkingTokens" IS NULL OR a."cachedInputTokens" IS NULL
             OR a."totalTokens" IS NULL) AS incomplete
    FROM "ProviderAttempt" a JOIN "UsageLog" r ON r."requestId" = a."requestId"
    WHERE r."apiKeyId" = ${apiKeyId}::uuid
  `;
  const { cost, unknown, incomplete, ...tokens } = totals;
  const knownTokens = Object.fromEntries(Object.entries(tokens).map(([field, value]) =>
    [field, value === null ? null : value.toString()]));

  const where = { apiKeyId };
  if (after) {
    const cursor = await tx.usageLog.findUnique({
      where: { requestId: after, apiKeyId }, select: { createdAt: true },
    });
    if (!cursor) throw new HttpError(400, 'INVALID_REQUEST');
    where.OR = [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, requestId: { lt: after } }];
  }
  const rows = await tx.usageLog.findMany({
    where, take: limit + 1, orderBy: [{ createdAt: 'desc' }, { requestId: 'desc' }],
    select: {
      requestId: true, status: true, createdAt: true, completedAt: true,
      attempts: {
        orderBy: { attemptNumber: 'asc' },
        select: {
          attemptNumber: true, status: true, provider: true, configuredModel: true, actualModel: true,
          createdAt: true, latencyMs: true, errorCode: true, inputTokens: true, outputTokens: true,
          thinkingTokens: true, cachedInputTokens: true, totalTokens: true, estimatedCost: true, currency: true,
        },
      },
    },
  });
  const history = rows.slice(0, limit).map(row => ({
    ...row,
    latencyMs: row.completedAt ? row.completedAt - row.createdAt : null,
    attemptCount: row.attempts.length,
    ...requestSpend(row.attempts),
    attempts: row.attempts.map(a => ({ ...a, estimatedCost: a.estimatedCost?.toFixed(10) ?? null })),
  }));
  return {
    key: { ...key, remainingRequests: key.requestLimit - key.usedRequests },
    logicalRequests, providerAttempts, knownTokens,
    knownEstimatedCost: cost?.toFixed(10) ?? '0.0000000000', currency: 'USD',
    unknownCostAttempts: Number(unknown), incompleteUsageAttempts: Number(incomplete),
    history, nextCursor: rows.length > limit ? history.at(-1).requestId : null,
  };
}

export async function getUsage(db, apiKeyId, page) {
  try {
    return await db.$transaction(tx => summary(tx, apiKeyId, page), { isolationLevel: 'RepeatableRead' });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, 'DATABASE_UNAVAILABLE');
  }
}
