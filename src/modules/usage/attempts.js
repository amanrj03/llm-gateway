import { HttpError } from '../../middleware/errors.js';

export async function beginAttempt(db, { requestId, attemptNumber, provider, configuredModel }) {
  try {
    await db.providerAttempt.create({
      data: { requestId, attemptNumber, provider, configuredModel, status: 'pending' },
      select: { attemptNumber: true },
    });
  } catch {
    // A lost acknowledgement might hide a committed attempt. Never dispatch or
    // mark that ambiguous request failed if a pending attempt actually exists.
    try {
      await db.usageLog.updateMany({
        where: { requestId, status: 'pending', attempts: { none: {} } },
        data: { status: 'failed', completedAt: new Date() },
      });
    } catch {
      // The committed admission remains visible when storage is unavailable.
    }
    throw new HttpError(503, 'ACCOUNTING_UNAVAILABLE');
  }
}

// Accept an existing transaction so a future router can record an intermediate
// attempt without closing its parent request.
export async function finishAttempt(tx, { requestId, attemptNumber }, outcome, errorCode) {
  const usage = outcome.usage;
  const status = errorCode ? 'failed' : 'succeeded';
  await tx.providerAttempt.update({
    where: { requestId_attemptNumber: { requestId, attemptNumber }, status: 'pending' },
    data: {
      status, errorCode, actualModel: outcome.actualModel, latencyMs: outcome.latencyMs,
      inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
      thinkingTokens: usage.thinkingTokens, cachedInputTokens: usage.cachedInputTokens,
      totalTokens: usage.totalTokens, estimatedCost: outcome.estimatedCost,
      pricingSnapshot: outcome.pricingSnapshot, currency: 'USD',
    },
    select: { attemptNumber: true },
  });
  return status;
}

export async function finalizeRequest(db, attempt, outcome, errorCode) {
  try {
    await db.$transaction(async tx => {
      const status = await finishAttempt(tx, attempt, outcome, errorCode);
      await tx.usageLog.update({
        where: { requestId: attempt.requestId, status: 'pending' },
        data: { status, completedAt: new Date() },
        select: { requestId: true },
      });
    });
  } catch {
    throw new HttpError(503, 'ACCOUNTING_UNAVAILABLE');
  }
}
