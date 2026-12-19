import { geminiConfig } from '../../config/env.js';
import { HttpError } from '../../middleware/errors.js';
import { generateGemini } from '../../providers/gemini.js';
import { ProviderError } from '../../providers/provider-errors.js';
import { emptyUsage } from '../../providers/provider-contract.js';
import { admitRequest } from '../budget/budget.service.js';
import { beginAttempt, finalizeRequest } from '../usage/attempts.js';

function publicFailure(code) {
  switch (code) {
    case 'PROVIDER_SAFETY_BLOCKED': return new HttpError(422, code);
    case 'PROVIDER_INVALID_RESPONSE': return new HttpError(502, code);
    case 'PROVIDER_DEADLINE_EXCEEDED':
    case 'PROVIDER_TIMEOUT': return new HttpError(504, code);
    case 'PROVIDER_RATE_LIMITED': return new HttpError(503, code);
    case 'PROVIDER_AUTH_ERROR':
    case 'PROVIDER_MODEL_UNAVAILABLE':
    case 'PROVIDER_CONFIG_ERROR': return new HttpError(503, 'PROVIDER_CONFIG_ERROR');
    case 'INTERNAL_ERROR': return new HttpError(500, code);
    default: return new HttpError(503, 'PROVIDER_UNAVAILABLE');
  }
}

export async function completeChat({ db, logger, env, signal, identity, input }) {
  const config = geminiConfig.safeParse(env);
  if (!config.success) throw publicFailure('PROVIDER_CONFIG_ERROR');
  const deadlineAt = identity.startedAt.getTime() + config.data.REQUEST_DEADLINE_MS;
  if (signal.aborted || Date.now() >= deadlineAt) throw publicFailure('PROVIDER_DEADLINE_EXCEEDED');

  const { requestId } = await admitRequest(db, identity, logger);
  const attempt = { requestId, attemptNumber: 1, provider: 'gemini', configuredModel: config.data.GEMINI_MODEL };
  await beginAttempt(db, attempt);

  let outcome;
  let errorCode;
  const start = performance.now();
  try {
    // The adapter rejects expired deadlines and aborted signals before fetch.
    outcome = await generateGemini(input, { env: config.data, signal, deadlineAt });
  } catch (error) {
    if (error instanceof ProviderError) {
      outcome = error;
      errorCode = error.code;
    } else {
      outcome = { usage: emptyUsage(), estimatedCost: null, latencyMs: Math.round(performance.now() - start) };
      errorCode = 'INTERNAL_ERROR';
    }
  }
  // Complete accounting even after a client disconnect. Never retry inference here.
  await finalizeRequest(db, attempt, outcome, errorCode);
  if (errorCode) throw publicFailure(errorCode);

  const { provider, actualModel, text, finishReason, usage, estimatedCost, currency, latencyMs } = outcome;
  return { provider, model: actualModel, text, finishReason, usage, estimatedCost, currency, latencyMs };
}
