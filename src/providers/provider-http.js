// Only adapters supply URLs and headers. Keep the abort timer alive through JSON consumption.
export async function postJson({ url, headers, payload, signal, deadlineAt, config, meta, fail, classify }) {
  const remaining = Math.min(config.REQUEST_DEADLINE_MS, deadlineAt === undefined ? Infinity : deadlineAt - Date.now());
  const timeout = Math.min(config.PROVIDER_TIMEOUT_MS, remaining);
  if (signal?.aborted) throw fail('PROVIDER_CANCELLED');
  if (!(timeout > 0)) throw fail('PROVIDER_DEADLINE_EXCEEDED');
  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: combined,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(payload),
    });
    meta.upstreamStatus = response.status;
    const body = await response.json();
    combined.throwIfAborted();
    return body;
  } catch (error) {
    if (signal?.aborted) throw fail('PROVIDER_CANCELLED');
    if (meta.upstreamStatus >= 400) throw fail(classify(meta.upstreamStatus));
    if (controller.signal.aborted) {
      throw fail(remaining <= config.PROVIDER_TIMEOUT_MS ? 'PROVIDER_DEADLINE_EXCEEDED' : 'PROVIDER_TIMEOUT');
    }
    if (error instanceof SyntaxError) throw fail('PROVIDER_INVALID_RESPONSE');
    // Native fetch rejects transport failures with TypeError. Do not reroute
    // arbitrary application exceptions or a rejected redirect.
    if (error instanceof TypeError && error.cause?.message !== 'unexpected redirect') {
      throw fail('PROVIDER_NETWORK_ERROR');
    }
    throw fail('PROVIDER_INVALID_RESPONSE');
  } finally {
    clearTimeout(timer);
  }
}
