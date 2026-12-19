import { expect, test, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createLogger } from '../src/lib/logger.js';
import { parseEnv } from '../src/config/env.js';
import { handleError } from '../src/middleware/errors.js';
import express from 'express';

function fixture(query) {
  const logs = [];
  const logger = createLogger('info', { write: line => logs.push(line) });
  const db = { $queryRaw: query };
  return { app: createApp({ db, logger }), logger, logs };
}

const url = 'postgresql://localhost/rentok_dev';

test('configuration validates limits and supports overrides', () => {
  expect(parseEnv({ DATABASE_URL: url, PROVIDER_TIMEOUT_MS: '2500' }))
    .toMatchObject({ PORT: 3000, PROVIDER_TIMEOUT_MS: 2500, REQUEST_DEADLINE_MS: 20000 });
  expect(() => parseEnv({ DATABASE_URL: url, PORT: '65536' })).toThrow('PORT');
  expect(() => parseEnv({ DATABASE_URL: url, REQUEST_DEADLINE_MS: '0' })).toThrow('REQUEST_DEADLINE_MS');
});

test('rejects missing, malformed and wrong-environment connections safely', () => {
  expect(() => parseEnv({})).toThrow('DATABASE_URL');
  expect(() => parseEnv({ DATABASE_URL: 'secret' })).toThrow(/^Invalid configuration for DATABASE_URL$/);
  expect(() => parseEnv({ NODE_ENV: 'test', DATABASE_URL: url })).toThrow('DATABASE_URL');
  expect(() => parseEnv({ DATABASE_URL: url.replace('_dev', '_test') })).toThrow('DATABASE_URL');
});

test('health generates fresh IDs and logs only safe request metadata', async () => {
  const { app, logs } = fixture(vi.fn().mockResolvedValue([]));
  const res = await request(app).get('/health?token=secret').set('Authorization', 'Bearer secret')
    .set('X-Request-Id', 'secret').expect(200);
  expect(res.body.requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(res.headers['x-request-id']).toBe(res.body.requestId);
  const second = await request(app).get('/health').expect(200);
  expect(second.body.requestId).not.toBe(res.body.requestId);
  expect(JSON.parse(logs[0])).toMatchObject({ route: '/health', status: 200, requestId: res.body.requestId });
  expect(logs.join('')).not.toContain('secret');
});

test('database error becomes a safe 503', async () => {
  const { app, logs } = fixture(async () => { throw new Error('secret'); });
  const res = await request(app).get('/health').expect(503);
  expect(res.body.error.code).toBe('DATABASE_UNAVAILABLE');
  expect(res.text + logs.join('')).not.toContain('secret');
});

test('unmatched routes do not log raw URLs', async () => {
  const { app, logs } = fixture();
  const res = await request(app).get('/secret').expect(404);
  expect(res.body.error.code).toBe('NOT_FOUND');
  expect(logs.join('')).not.toContain('secret');
});

test('unexpected errors never disclose exception text', async () => {
  const app = express();
  app.use(() => { throw new Error('secret'); });
  app.use(handleError);
  const res = await request(app).get('/').expect(500);
  expect(res.body.error.code).toBe('INTERNAL_ERROR');
  expect(res.text).not.toContain('secret');
});

test('structured logging redacts credentials and request content', () => {
  const { logger, logs } = fixture();
  logger.info({ DATABASE_URL: 'secret', req: { headers: { authorization: 'secret' }, body: 'secret' },
    user: { keyHash: 'secret' }, GEMINI_API_KEY: 'secret', ADMIN_SECRET: 'secret' });
  expect(logs[0]).toContain('[REDACTED]');
  expect(logs[0]).not.toContain('secret');
});
