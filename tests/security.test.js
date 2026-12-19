import { randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import request from 'supertest';
import { test, expect, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { limitsSchema, parseServerEnv } from '../src/config/env.js';
import { gatewayServer } from '../src/lib/http-server.js';
import { createProtection } from '../src/middleware/protection.js';

const logger = { info: vi.fn(), error: vi.fn() };
const production = {
  NODE_ENV: 'production', DATABASE_URL: 'postgresql://user:fixture@localhost/db',
  ADMIN_API_KEY: 'adm_' + randomBytes(32).toString('hex'),
  GEMINI_API_KEY: randomBytes(24).toString('hex'),
};
test('production defaults and optional fallback are validated without revealing values', () => {
  expect(parseServerEnv(production)).toMatchObject({
    FALLBACK_ENABLED: 'false', MAX_KEY_REQUEST_LIMIT: 1000, KEY_RATE_LIMIT_REQUESTS: 10,
    KEY_RATE_LIMIT_WINDOW_MS: 60000, MAX_CONCURRENT_REQUESTS_PER_KEY: 2, MAX_CONCURRENT_INFERENCE_REQUESTS: 10,
  });
  expect(() => parseServerEnv({ ...production, FALLBACK_ENABLED: 'true' })).toThrow('GROQ_API_KEY');
  for (const [field, bad] of Object.entries({
    NODE_ENV: 'staging', DATABASE_URL: 'postgresql://localhost/db', GEMINI_API_KEY: undefined,
    GEMINI_MODEL: 'https://invalid', PORT: '0', LOG_LEVEL: 'verbose', REQUEST_DEADLINE_MS: -1,
    PROVIDER_TIMEOUT_MS: 120001, MAX_KEY_REQUEST_LIMIT: 2147483648,
    KEY_RATE_LIMIT_WINDOW_MS: 0, KEY_RATE_LIMIT_REQUESTS: 0.5,
    MAX_CONCURRENT_INFERENCE_REQUESTS: -1, MAX_CONCURRENT_REQUESTS_PER_KEY: 0,
  })) {
    const parse = () => parseServerEnv({ ...production, [field]: bad });
    expect(parse).toThrow(field);
    expect(parse).not.toThrow(production.ADMIN_API_KEY);
    expect(parse).not.toThrow(production.GEMINI_API_KEY);
  }
});

test('admin response is not cacheable or cross-origin readable, trust proxy remains off', async () => {
  const db = { apiKey: { findMany: async () => [] } };
  const app = createApp({ db, logger, adminKey: production.ADMIN_API_KEY });
  expect(app.get('trust proxy')).toBe(false);
  const res = await request(app).get('/admin/keys').set('Authorization', 'Bearer ' + production.ADMIN_API_KEY)
    .set('Origin', 'https://example.org').expect(200);
  expect(res.headers).toMatchObject({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'" });
  for (const h of ['access-control-allow-origin', 'x-powered-by', 'etag']) expect(res.headers[h]).toBeUndefined();
});

test('shared pre-auth ceiling bounds lookup traffic regardless of forwarded addresses', async () => {
  const findUnique = vi.fn().mockResolvedValue(null);
  let now = 0;
  const app = createApp({ db: { apiKey: { findUnique } }, logger, geminiEnv: {}, now: () => now });
  const post = () => request(app).post('/v1/chat/completions')
    .set('Authorization', 'Bearer vg_' + randomBytes(32).toString('base64url'));
  for (let i = 0; i < 100; i++) await post().expect(401);
  await post().set('X-Forwarded-For', '192.0.2.1').expect(429, /AUTH_RATE_LIMIT_EXCEEDED/);
  expect(findUnique).toHaveBeenCalledTimes(100);
  now = 1000;
  await post().expect(401);
});

test('full rate map refuses new IDs without dropping live counters and clears at expiry', () => {
  let now = 0;
  const p = createProtection(limitsSchema.parse({ KEY_RATE_LIMIT_REQUESTS: 1 }), () => now);
  const res = { setHeader: vi.fn() };
  for (let i = 0; i < 10000; i++) p.acquire(String(i), res)();
  expect(() => p.acquire('another', res)).toThrow('GATEWAY_OVERLOADED');
  expect(() => p.acquire('0', res)).toThrow('RATE_LIMIT_EXCEEDED');
  now = 60000;
  p.acquire('another', res)();
});

test.each(['SIGTERM', 'SIGINT'])('%s closes listener and waits for disconnected accounting work', async signal => {
  const db = { $disconnect: vi.fn() };
  const app = createApp({ db, logger });
  const signals = new EventEmitter();
  const server = gatewayServer(app, db, logger, signals);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  expect(server.headersTimeout).toBe(10000);
  expect(server.requestTimeout).toBe(30000);
  const release = app.locals.protection.acquire('busy', {});
  const closed = once(server, 'close');
  signals.emit(signal);
  signals.emit(signal);
  await closed;
  expect(server.listening).toBe(false);
  expect(db.$disconnect).not.toHaveBeenCalled();
  expect(() => app.locals.protection.acquire('new', {})).toThrow('GATEWAY_OVERLOADED');
  release();
  await vi.waitFor(() => expect(db.$disconnect).toHaveBeenCalledOnce());
});

test('shutdown deadline bounds a stalled database disconnect', async () => {
  const db = { $disconnect: () => new Promise(() => {}) };
  const signals = Object.assign(new EventEmitter(), { exit: vi.fn() });
  const server = gatewayServer(createApp({ db, logger }), db, logger, signals);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  vi.useFakeTimers();
  try {
    signals.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(24999);
    expect(signals.exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(signals.exit).toHaveBeenCalledWith(1);
  } finally {
    vi.useRealTimers();
  }
});
