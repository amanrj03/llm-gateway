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

// The caller owns the transaction and decides whether this closes the logical request.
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

export async function transitionToGroq(db, primary, failure, model) {
  const next = { requestId: primary.requestId, attemptNumber: 2, provider: 'groq', configuredModel: model };
  try {
    await db.$transaction(async tx => {
      await finishAttempt(tx, primary, failure, failure.code);
      await tx.providerAttempt.create({ data: { ...next, status: 'pending' }, select: { attemptNumber: true } });
    });
    return next;
  } catch {
    throw new HttpError(503, 'ACCOUNTING_UNAVAILABLE');
  }
}
