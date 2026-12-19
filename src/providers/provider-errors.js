const eligible = new Set([
  'PROVIDER_NETWORK_ERROR', 'PROVIDER_TIMEOUT', 'PROVIDER_RATE_LIMITED', 'PROVIDER_UNAVAILABLE',
]);

export class ProviderError extends Error {
  constructor(code, metadata) {
    super(code);
    this.name = 'ProviderError';
    this.code = code;
    this.fallbackEligible = eligible.has(code);
    Object.assign(this, metadata);
  }
}

export function geminiHttpError(status, error) {
  if (Array.isArray(error?.details) && error.details.some(d =>
    ['API_KEY_INVALID', 'API_KEY_EXPIRED', 'API_KEY_SERVICE_BLOCKED'].includes(d?.reason))) {
    return 'PROVIDER_AUTH_ERROR';
  }
  if ([401, 403].includes(status)) return 'PROVIDER_AUTH_ERROR';
  if (status === 404) return 'PROVIDER_MODEL_UNAVAILABLE';
  if (status === 402 || error?.status === 'FAILED_PRECONDITION') return 'PROVIDER_CONFIG_ERROR';
  if (status === 400) return 'PROVIDER_INVALID_REQUEST';
  if (status === 429) return 'PROVIDER_RATE_LIMITED';
  if ([500, 502, 503, 504].includes(status)) return 'PROVIDER_UNAVAILABLE';
  return 'PROVIDER_HTTP_ERROR';
}

export function groqHttpError(status, error) {
  if (error?.code === 'content_policy_violation') return 'PROVIDER_SAFETY_BLOCKED';
  if ([401, 403].includes(status)) return 'PROVIDER_AUTH_ERROR';
  if (status === 404 || error?.code === 'model_not_found') return 'PROVIDER_MODEL_UNAVAILABLE';
  if ([400, 413, 422].includes(status)) return 'PROVIDER_INVALID_REQUEST';
  if (status === 429) return 'PROVIDER_RATE_LIMITED';
  if ([500, 502, 503, 504].includes(status)) return 'PROVIDER_UNAVAILABLE';
  return 'PROVIDER_HTTP_ERROR';
}
