import { geminiConfig, parseFallback } from '../../config/env.js';
import { HttpError } from '../../middleware/errors.js';
import { routeProviders } from '../../providers/provider-router.js';
import { admitRequest } from '../budget/budget.service.js';

function publicFailure(code) {
  switch (code) {
    case 'ALL_PROVIDERS_FAILED':
    case 'PROVIDER_CANCELLED': return new HttpError(503, code);
    case 'NOT_DISPATCHED_CANCELLED': return new HttpError(503, 'PROVIDER_CANCELLED');
    case 'NOT_DISPATCHED_DEADLINE': return new HttpError(504, 'PROVIDER_DEADLINE_EXCEEDED');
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
  let fallback;
  try {
    fallback = parseFallback(env);
  } catch {
    throw publicFailure('PROVIDER_CONFIG_ERROR');
  }
  const deadlineAt = identity.startedAt.getTime() + config.data.REQUEST_DEADLINE_MS;
  if (signal.aborted) throw publicFailure('PROVIDER_CANCELLED');
  if (Date.now() >= deadlineAt) throw publicFailure('PROVIDER_DEADLINE_EXCEEDED');

  const { requestId } = await admitRequest(db, identity, logger);
  const { outcome, errorCode } = await routeProviders({
    db, requestId, logger, input, primary: config.data, fallback, signal, deadlineAt,
  });
  if (errorCode) throw publicFailure(errorCode);

  const { provider, actualModel, text, finishReason, usage, estimatedCost, currency, latencyMs } = outcome;
  return { provider, model: actualModel, text, finishReason, usage, estimatedCost, currency, latencyMs };
}
