import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv as readVariables } from 'node:util';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { parseEnv } from '../src/config/env.js';
import { createDatabase } from '../src/lib/prisma.js';
import { createLogger } from '../src/lib/logger.js';
import { generateKey } from '../src/lib/keys.js';
import { requireVirtualKey } from '../src/middleware/auth.js';
import { handleError, HttpError } from '../src/middleware/errors.js';
import { requestId } from '../src/middleware/request-id.js';
import { createKey, updateKey } from '../src/modules/keys/keys.service.js';
import { admitRequest } from '../src/modules/budget/budget.service.js';
import { chatRequest } from '../src/providers/provider-contract.js';

const env = parseEnv({ ...readVariables(readFileSync('.env.test', 'utf8')), NODE_ENV: 'test' });
const db = createDatabase(env.DATABASE_URL);
const peer = createDatabase(env.DATABASE_URL);
const ids = [];

beforeAll(async () => {
  for (const client of [db, peer]) {
    const [row] = await client.$queryRaw`SELECT current_database() AS name`;
    if (row.name !== 'rentok_test') throw new Error('Unexpected test database');
  }
});
afterAll(async () => {
  try {
    if (ids.length) await db.$transaction([
      db.usageLog.deleteMany({ where: { apiKeyId: { in: ids } } }),
      db.apiKey.deleteMany({ where: { id: { in: ids } } }),
    ]);
  } finally {
    await Promise.all([db.$disconnect(), peer.$disconnect()]);
  }
});

async function key(requestLimit) {
  const created = await createKey(db, { name: 'budget integration', requestLimit });
  ids.push(created.id);
  return created;
}

function admission(apiKeyId, requestId = randomUUID()) {
  return { apiKeyId, requestId };
}

async function verify(id, count, limit, active = true) {
  const row = await db.apiKey.findUniqueOrThrow({
    where: { id },
    select: { usedRequests: true, requestLimit: true, isActive: true,
      requests: { select: { requestId: true, status: true, completedAt: true, attempts: true } } },
  });
  expect(row).toMatchObject({ usedRequests: count, requestLimit: limit, isActive: active });
  expect(row.requests).toHaveLength(count);
  for (const log of row.requests) {
    expect(log).toMatchObject({ status: 'pending', completedAt: null, attempts: [] });
  }
  return row.requests.map(log => log.requestId).sort();
}

// Private test pipeline only. There is no provider import or production chat route.
function harness(client = db, budgetDb = client) {
  const app = express();
  const reserve = vi.fn(meta => admitRequest(budgetDb, meta));
  const provider = vi.fn();
  app.use(requestId);
  app.post('/test', requireVirtualKey(client), express.json({ limit: '32kb' }), async (req, res) => {
    if (!chatRequest.safeParse(req.body).success) throw new HttpError(400, 'INVALID_REQUEST');
    const { apiKeyId, requestId } = res.locals;
    const record = await reserve({ apiKeyId, requestId });
    await provider(record);
    res.json({ requestId });
  });
  app.use(handleError);
  function send(token, body = { messages: [{ role: 'user', content: 'test' }] }) {
    const call = request(app).post('/test').set('X-Request-Id', 'untrusted');
    if (token) call.set('Authorization', 'Bearer ' + token);
    return call.send(body);
  }
  return { send, reserve, provider };
}

test.each([[1, 10], [5, 20]])('limit %i across %i concurrent calls through two pools', async (limit, n) => {
  const { id, apiKey } = await key(limit);
  const apps = [harness(db), harness(peer)];
  const results = await Promise.all(Array.from({ length: n }, (_, i) => apps[i % 2].send(apiKey)));
  const admitted = results.filter(r => r.status === 200);
  const rejected = results.filter(r => r.status === 429);
  expect(admitted).toHaveLength(limit);
  expect(rejected).toHaveLength(n - limit);
  for (const r of rejected) {
    expect(r.body.error.code).toBe('BUDGET_EXHAUSTED');
    expect(r.headers['retry-after']).toBeUndefined();
  }
  expect(new Set(results.map(r => r.body.requestId)).size).toBe(n);
  expect(results.every(r => r.body.requestId !== 'untrusted')).toBe(true);
  const committed = await verify(id, limit, limit);
  expect(committed).toEqual(admitted.map(r => r.body.requestId).sort());
  expect(apps.flatMap(a => a.provider.mock.calls.map(([record]) => record.requestId)).sort()).toEqual(committed);
});

test('duplicate usage primary key rolls back a real increment and timestamp change', async () => {
  const { id } = await key(2);
  const meta = admission(id);
  await db.apiKey.update({ where: { id }, data: { updatedAt: new Date(0) } });
  const record = await admitRequest(db, meta);
  expect(record).toEqual({ ...meta, status: 'pending', createdAt: expect.any(Date) });
  const readTime = () => db.apiKey.findUnique({ where: { id }, select: { updatedAt: true } });
  const before = await readTime();
  expect(before.updatedAt.getTime()).toBeGreaterThan(0);
  await expect(admitRequest(peer, meta)).rejects.toMatchObject({ status: 500, code: 'INTERNAL_ERROR' });
  expect(await readTime()).toEqual(before);
  expect(await verify(id, 1, 2)).toEqual([meta.requestId]);
  await admitRequest(peer, admission(id));
  await verify(id, 2, 2);
});

// The first writer holds the row until PostgreSQL confirms another session
// is blocked by this transaction. Poll from a separate connection.
async function observeWait(tx) {
  const [{ pid }] = await tx.$queryRaw`SELECT pg_backend_pid() AS pid`;
  const end = Date.now() + 1400;
  while (Date.now() < end) {
    const [row] = await db.$queryRaw`
      SELECT EXISTS (SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database() AND usename = current_user
        AND ${pid}::int = ANY(pg_blocking_pids(pid))) AS waiting`;
    if (row.waiting) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Expected overlapping PostgreSQL writers');
}

test.each(['reduce', 'revoke', 'increase', 'reserve'])('admission commits before waiting %s', async action => {
  const { id } = await key(2);
  await admitRequest(db, admission(id));
  let other;
  // Hold the real Prisma transaction open after both writes, just for synchronization.
  const gate = {
    $transaction: (work, options) => db.$transaction(async tx => {
      const log = await work(tx);
      const changes = { reduce: { requestLimit: 1 }, revoke: { isActive: false }, increase: { requestLimit: 3 } };
      other = Promise.allSettled([action === 'reserve'
        ? admitRequest(peer, admission(id)) : updateKey(peer, id, changes[action])]);
      await observeWait(tx);
      return log;
    }, options),
  };
  await admitRequest(gate, admission(id));
  const [result] = await other;
  if (action === 'reduce') expect(result.reason).toMatchObject({ status: 409, code: 'BUDGET_LIMIT_BELOW_USAGE' });
  else if (action === 'reserve') expect(result.reason).toMatchObject({ status: 429, code: 'BUDGET_EXHAUSTED' });
  else expect(result.status).toBe('fulfilled');
  await verify(id, 2, action === 'increase' ? 3 : 2, action !== 'revoke');
  if (action === 'increase') {
    await admitRequest(peer, admission(id));
    await verify(id, 3, 3);
  }
});

test.each(['reduce', 'revoke', 'increase'])('%s commits between authentication and reservation', async action => {
  const { id, apiKey } = await key(2);
  await admitRequest(db, admission(id));
  const changes = { reduce: { requestLimit: 1 }, revoke: { isActive: false }, increase: { requestLimit: 3 } };
  const app = harness(peer);
  let pending;
  await db.$transaction(async tx => {
    await updateKey(tx, id, changes[action]);
    pending = app.send(apiKey).then(r => r);
    await observeWait(tx);
    expect(app.reserve).toHaveBeenCalledOnce();
    expect(app.provider).not.toHaveBeenCalled();
  });
  const res = await pending;
  expect(res.status).toBe({ reduce: 429, revoke: 401, increase: 200 }[action]);
  expect(app.provider).toHaveBeenCalledTimes(action === 'increase' ? 1 : 0);
  await verify(id, action === 'increase' ? 2 : 1, { reduce: 1, revoke: 2, increase: 3 }[action], action !== 'revoke');
});

test('different keys enforce independent caps during a shared burst', async () => {
  const keys = await Promise.all([key(2), key(3)]);
  const app = harness();
  const responses = await Promise.all(Array.from({ length: 12 }, (_, i) => app.send(keys[i % 2].apiKey)));
  expect(responses.filter(r => r.status === 200)).toHaveLength(5);
  expect(responses.filter(r => r.status === 429)).toHaveLength(7);
  for (const k of keys) await verify(k.id, k.requestLimit, k.requestLimit);
});

test('unreachable PostgreSQL after successful auth prevents dispatch', async () => {
  const { id, apiKey } = await key(1);
  const offline = createDatabase('postgresql://127.0.0.1:1/rentok_test');
  try {
    const app = harness(db, offline);
    const res = await app.send(apiKey);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('DATABASE_UNAVAILABLE');
    expect(app.provider).not.toHaveBeenCalled();
    await verify(id, 0, 1);
  } finally {
    await offline.$disconnect();
  }
});

test('bad credentials and invalid bodies stop before reservation', async () => {
  const { id, apiKey } = await key(1);
  const app = harness();
  await app.send().expect(401);
  await app.send(generateKey()).expect(401);
  await app.send(apiKey, { messages: [] }).expect(400);
  await app.send(apiKey, { requestId: randomUUID(), messages: [{ role: 'user', content: 'test' }] }).expect(400);
  await updateKey(db, id, { isActive: false });
  await app.send(apiKey).expect(401);
  expect(app.reserve).not.toHaveBeenCalled();
  expect(app.provider).not.toHaveBeenCalled();
  await verify(id, 0, 1, false);
});

test('admission logs contain only identifiers, outcome and latency alongside Pino metadata', async () => {
  const { id } = await key(1);
  const lines = [];
  const logger = createLogger('info', { write: line => lines.push(JSON.parse(line)) });
  await admitRequest(db, admission(id), logger);
  await expect(admitRequest(db, admission(id), logger)).rejects.toMatchObject({ status: 429 });
  expect(lines.map(line => line.outcome)).toEqual(['ADMITTED', 'BUDGET_EXHAUSTED']);
  for (const line of lines) {
    expect(Object.keys(line).sort()).toEqual(['apiKeyId', 'latencyMs', 'level', 'msg', 'outcome', 'requestId', 'time']);
  }
});

test('a failed provider spy sees committed usage and does not refund the unit', async () => {
  const { id, apiKey } = await key(1);
  const app = harness();
  let visible;
  app.provider.mockImplementation(async ({ requestId }) => {
    visible = await peer.usageLog.count({ where: { requestId, status: 'pending' } });
    throw new Error('simulated provider failure');
  });
  await app.send(apiKey).expect(500);
  expect(visible).toBe(1);
  await app.send(apiKey).expect(429);
  expect(app.provider).toHaveBeenCalledOnce();
  await verify(id, 1, 1);
});
