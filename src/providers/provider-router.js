import { generateGemini } from './gemini.js';
import { generateGroq } from './groq.js';
import { ProviderError } from './provider-errors.js';
import { emptyUsage } from './provider-contract.js';
import { beginAttempt, transitionToGroq, finalizeRequest } from '../modules/usage/attempts.js';

// Avoid starting a second remote call in the final fraction of a second.
const minimumFallbackMs = 250;

async function execute(adapter, input, options) {
  const start = performance.now();
  try {
    return { outcome: await adapter(input, options) };
  } catch (error) {
    if (error instanceof ProviderError) return { outcome: error, errorCode: error.code };
    return { errorCode: 'INTERNAL_ERROR', outcome: {
      usage: emptyUsage(), estimatedCost: null, latencyMs: Math.round(performance.now() - start),
    } };
  }
}

export async function routeProviders({ db, requestId, logger, input, primary, fallback, signal, deadlineAt }) {
  const first = { requestId, attemptNumber: 1, provider: 'gemini', configuredModel: primary.GEMINI_MODEL };
  await beginAttempt(db, first);
  const result = await execute(generateGemini, input, { env: primary, signal, deadlineAt });
  const eligible = result.outcome instanceof ProviderError && result.outcome.fallbackEligible;
  const canSwitch = eligible && fallback.FALLBACK_ENABLED === 'true' &&
    !signal.aborted && deadlineAt - Date.now() >= minimumFallbackMs;
  logger?.info({ requestId, provider: first.provider, attemptNumber: 1,
    errorCode: result.errorCode, fallbackEligible: eligible, fallbackPlanned: canSwitch }, 'primary outcome');
  if (!canSwitch) {
    await finalizeRequest(db, first, result.outcome, result.errorCode);
    return result;
  }

  // No fetch until both writes commit. Database exceptions never enter the provider catch.
  const second = await transitionToGroq(db, first, result.outcome, fallback.GROQ_MODEL);
  let last;
  if (signal.aborted || deadlineAt - Date.now() < minimumFallbackMs) {
    last = {
      errorCode: signal.aborted ? 'NOT_DISPATCHED_CANCELLED' : 'NOT_DISPATCHED_DEADLINE',
      outcome: { usage: emptyUsage(), estimatedCost: null, latencyMs: null },
    };
  } else {
    last = await execute(generateGroq, input, { env: fallback, signal, deadlineAt });
  }
  await finalizeRequest(db, second, last.outcome, last.errorCode);
  if (last.outcome instanceof ProviderError && last.outcome.fallbackEligible &&
      last.errorCode !== 'PROVIDER_TIMEOUT') return { errorCode: 'ALL_PROVIDERS_FAILED' };
  return last;
}
