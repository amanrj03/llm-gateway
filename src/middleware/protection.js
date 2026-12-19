import { HttpError } from './errors.js';

// One monotonic fixed window for the whole map. Expire lazily and never evict a live counter.
function windowCounter(limit, duration, now) {
  const counts = new Map();
  let end = now() + duration;
  return (id, res, code) => {
    const time = now();
    if (time >= end) {
      counts.clear();
      end = time + duration;
    }
    const count = counts.get(id) ?? 0;
    if (count >= limit) {
      res.setHeader('Retry-After', String(Math.ceil((end - time) / 1000)));
      throw new HttpError(429, code);
    }
    if (!count && counts.size >= 10000) throw new HttpError(503, 'GATEWAY_OVERLOADED');
    counts.set(id, count + 1);
  };
}

export function createProtection(config, now = () => performance.now()) {
  const coarse = windowCounter(100, 1000, now);
  const rate = windowCounter(config.KEY_RATE_LIMIT_REQUESTS, config.KEY_RATE_LIMIT_WINDOW_MS, now);
  const active = new Map();
  let total = 0;
  let drained;
  let closing = false;
  return {
    beforeAuth(req, res, next) {
      if (closing) throw new HttpError(503, 'GATEWAY_OVERLOADED');
      coarse('chat', res, 'AUTH_RATE_LIMIT_EXCEEDED');
      next();
    },
    acquire(id, res) {
      if (closing) throw new HttpError(503, 'GATEWAY_OVERLOADED');
      rate(id, res, 'RATE_LIMIT_EXCEEDED');
      // No await between checking both limits and incrementing both counters.
      const current = active.get(id) ?? 0;
      if (current >= config.MAX_CONCURRENT_REQUESTS_PER_KEY) throw new HttpError(429, 'KEY_CONCURRENCY_EXCEEDED');
      if (total >= config.MAX_CONCURRENT_INFERENCE_REQUESTS) throw new HttpError(503, 'GATEWAY_OVERLOADED');
      total++;
      active.set(id, current + 1);
      return () => {
        const remaining = active.get(id) - 1;
        if (remaining) active.set(id, remaining);
        else active.delete(id);
        if (--total === 0) drained?.();
      };
    },
    drain() {
      closing = true;
      // HTTP close can precede accounting when the caller disconnects.
      if (total) return new Promise(resolve => { drained = resolve; });
    },
  };
}
