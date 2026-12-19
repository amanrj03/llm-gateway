import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv as readVariables } from 'node:util';
import express from 'express';
import { beforeAll, afterAll, test, expect, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createDatabase } from '../src/lib/prisma.js';
import { createLogger } from '../src/lib/logger.js';
import { generateKey, digest } from '../src/lib/keys.js';
import { parseEnv, parseServerEnv } from '../src/config/env.js';
import { requireVirtualKey } from '../src/middleware/auth.js';
import { requestId } from '../src/middleware/request-id.js';
import { handleError } from '../src/middleware/errors.js';

const config = parseEnv({ ...readVariables(readFileSync('.env.test', 'utf8')), NODE_ENV: 'test' });
const db = createDatabase(config.DATABASE_URL);
const adminKey = 'adm_' + randomBytes(32).toString('hex');
const logs = [];
const logger = createLogger('info', { write: line => logs.push(line) });
const app = createApp({ db, logger, adminKey });
const path = '/admin/keys';
const input = { name: '  Development Client  ', requestLimit: 100 };
const ids = [];
const auth = call => call.set('Authorization', 'Bearer ' + adminKey);
const patch = id => auth(request(app).patch(path + '/' + id));
const list = () => auth(request(app).get(path));
async function create() {
  const res = await auth(request(app).post(path)).send(input).expect(201);
  ids.push(res.body.data.id);
  return res;
}

function probe(database) {
  const isolated = express();
  isolated.use(requestId);
  isolated.get('/probe', requireVirtualKey(database), (req, res) => res.json(res.locals));
  isolated.use(handleError);
  return token => {
    const call = request(isolated).get('/probe');
    return token === undefined ? call : call.set('Authorization', 'Bearer ' + token);
  };
}
const check = probe(db);

beforeAll(async () => {
  const [actual] = await db.$queryRaw`SELECT current_database() AS name`;
  if (actual.name !== 'rentok_test') throw new Error('Unexpected test database');
});
afterAll(async () => {
  if (ids.length) await db.apiKey.deleteMany({ where: { id: { in: ids } } });
  await db.$disconnect();
});

test('generated sample contains distinct 32-byte secrets with stable SHA-256 digests', () => {
  const keys = Array.from({ length: 64 }, generateKey);
  for (const key of keys) {
    expect(key).toMatch(/^vg_[\w-]{43}$/);
    expect(Buffer.from(key.slice(3), 'base64url')).toHaveLength(32);
    expect(digest(key)).toBe(createHash('sha256').update(key).digest('hex'));
  }
  expect(new Set(keys).size).toBe(64);
  expect(new Set(keys.map(digest)).size).toBe(64);
});

test('server rejects missing and weak admin keys and tests reject remote databases', () => {
  for (const value of [undefined, 'adm_short', 'adm_' + 'a'.repeat(64), generateKey()]) {
    expect(() => parseServerEnv({ ...config, ADMIN_API_KEY: value })).toThrow('ADMIN_API_KEY');
  }
  expect(parseServerEnv({ ...config, ADMIN_API_KEY: adminKey }).ADMIN_API_KEY === adminKey).toBe(true);
  expect(() => parseEnv({ NODE_ENV: 'test', DATABASE_URL: 'postgresql://example.org/rentok_test' })).toThrow();
});

test('all admin operations authenticate before parsing', async () => {
  for (const call of [request(app).get(path), request(app).post(path), request(app).patch(path + '/bad')]) {
    const res = await call.expect(401);
    expect(res.body.error.code).toBe('INVALID_ADMIN_CREDENTIAL');
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
  }
  await request(app).post(path).type('json').send('{').expect(401);
});

test('malformed, incorrect, short, long and duplicate credentials fail safely', async () => {
  for (const header of ['Basic token', 'Bearer', 'Bearer adm_x', 'Bearer adm_' + 'a'.repeat(300),
    'Bearer adm_' + randomBytes(32).toString('hex'), 'Bearer ' + adminKey + ' extra',
    ['Bearer ' + adminKey, 'Bearer other']]) {
    await request(app).get(path).set('Authorization', header).expect(401);
  }
});

test('creation reveals once, persists digest only, and logs no credentials', async () => {
  const res = await create();
  const key = res.body.data;
  expect(res.headers['cache-control']).toBe('no-store');
  expect(key).toMatchObject({ name: 'Development Client', usedRequests: 0, isActive: true,
    requestLimit: 100, remainingRequests: 100 });
  expect(key.apiKey).toMatch(/^vg_[\w-]{43}$/);
  expect(key.keyPrefix).toBe(key.apiKey.slice(0, 11));
  const stored = await db.apiKey.findUniqueOrThrow({ where: { id: key.id } });
  expect(stored.keyHash).toBe(digest(key.apiKey));
  expect(JSON.stringify(stored).includes(key.apiKey)).toBe(false);
  await request(app).get(path).set('Authorization', 'Bearer ' + key.apiKey).expect(401);
  const update = await patch(key.id).send({ requestLimit: 200 }).expect(200);
  let cursor;
  let found;
  do {
    const page = await list().query({ limit: 2, after: cursor }).expect(200);
    expect(page.body.data.length).toBeLessThanOrEqual(2);
    expect(page.text).not.toMatch(/"apiKey"|"keyHash"/);
    expect(page.text.includes(key.apiKey) || page.text.includes(stored.keyHash)).toBe(false);
    found = page.body.data.find(row => row.id === key.id);
    cursor = page.body.nextCursor;
  } while (!found && cursor);
  expect(found).toEqual(update.body.data);
  expect(found.remainingRequests).toBe(200);
  expect(update.text).not.toMatch(/"apiKey"|"keyHash"/);
  expect(res.text).not.toContain('keyHash');
  for (const secret of [key.apiKey, adminKey, stored.keyHash]) {
    expect((logs.join('') + update.text).includes(secret)).toBe(false);
  }
});

test('strict create validation rejects invalid names, limits and mass assignment', async () => {
  for (const invalid of [{ name: ' ' }, { name: 'a'.repeat(101) }, { name: 7 }, { name: generateKey() },
    ...[0, -1, 1.5, '5', 2147483648].map(requestLimit => ({ requestLimit })),
    ...['id', 'apiKey', 'usedRequests', 'keyHash', 'createdAt', 'isActive', 'keyPrefix'].map(k => ({ [k]: 1 }))]) {
    await auth(request(app).post(path)).send({ ...input, ...invalid }).expect(400);
  }
  await auth(request(app).post(path)).type('json').send('{').expect(400);
  await auth(request(app).post(path)).send({ name: 'x'.repeat(34000) }).expect(413);
});

test('pagination has bounded size and stable ordering', async () => {
  await create();
  await create();
  const first = (await list().query({ limit: 1 }).expect(200)).body;
  expect(first.nextCursor).toBe(first.data[0].id);
  const next = (await list().query({ limit: 1, after: first.nextCursor }).expect(200)).body;
  expect(next.data[0].id > first.nextCursor).toBe(true);
  for (const query of [{ limit: 51 }, { limit: 0 }, { after: 'bad' }, { filter: 'x' }]) {
    await list().query(query).expect(400);
  }
});

test('guarded limit changes preserve usage and reject a combined conflicting update', async () => {
  const { id } = (await create()).body.data;
  await db.apiKey.update({ where: { id }, data: { usedRequests: 60 } });
  for (const requestLimit of [200, 80, 60]) {
    const res = await patch(id).send({ requestLimit }).expect(200);
    expect(res.body.data).toMatchObject({ usedRequests: 60, remainingRequests: requestLimit - 60 });
  }
  const conflict = await patch(id).send({ requestLimit: 40, isActive: false }).expect(409);
  expect(conflict.body.error.code).toBe('BUDGET_LIMIT_BELOW_USAGE');
  expect(await db.apiKey.findUnique({ where: { id }, select: { isActive: true, requestLimit: true } }))
    .toEqual({ isActive: true, requestLimit: 60 });
});

test('patch only accepts supported fields and valid identifiers', async () => {
  const { id } = (await create()).body.data;
  for (const invalid of [{}, { isActive: 'true' }, { requestLimit: 0 },
    ...['id', 'apiKey', 'keyHash', 'keyPrefix', 'usedRequests', 'createdAt', 'name'].map(k => ({ [k]: 1 }))]) {
    await patch(id).send(invalid).expect(400);
  }
  await patch('bad').send({ isActive: false }).expect(400);
  await patch(randomUUID()).send({ isActive: false }).expect(404);
});

test('valid virtual auth only attaches ID, revocation and reactivation preserve usage', async () => {
  const { apiKey, id } = (await create()).body.data;
  await db.apiKey.update({ where: { id }, data: { usedRequests: 7 } });
  const ok = await check(apiKey).expect(200);
  expect(ok.body).toEqual({ apiKeyId: id, requestId: expect.any(String) });
  await patch(id).send({ isActive: false }).expect(200);
  for (const token of [apiKey, generateKey(), 'vg_bad', adminKey, '']) {
    const res = await check(token).expect(401);
    expect(res.body.error.code).toBe('INVALID_API_KEY');
  }
  const enabled = await patch(id).send({ isActive: true }).expect(200);
  expect(enabled.body.data.usedRequests).toBe(7);
  await check(apiKey).expect(200);
  expect((await db.apiKey.findUnique({ where: { id }, select: { usedRequests: true } })).usedRequests).toBe(7);
});

test('database outages and uniqueness errors fail closed without exposing details', async () => {
  const error = new Error('private-details');
  const fail = vi.fn().mockRejectedValue(error);
  const broken = { apiKey: { findUnique: fail, findMany: fail,
    create: vi.fn().mockRejectedValue({ code: 'P2002', message: 'private-details' }) } };
  const isolated = createApp({ db: broken, logger, adminKey });
  const responses = [
    await probe(broken)(generateKey()).expect(503),
    await auth(request(isolated).get(path)).expect(503),
    await auth(request(isolated).post(path)).send(input).expect(500),
  ];
  expect((responses.map(res => res.text).join('') + logs.join(''))).not.toContain('private-details');
});

test('missing virtual credentials are rejected before lookup', async () => {
  const findUnique = vi.fn();
  await probe({ apiKey: { findUnique } })().expect(401);
  expect(findUnique).not.toHaveBeenCalled();
});

test('limit reduction waits for concurrent consumption and rechecks the committed value', async () => {
  const { id } = (await create()).body.data;
  let pending;
  await db.$transaction(async tx => {
    await tx.apiKey.update({ where: { id }, data: { usedRequests: 60 } });
    pending = patch(id).send({ requestLimit: 40 }).then(res => res);
    // Observe the blocked UPDATE on a separate connection before committing.
    const until = Date.now() + 2500;
    while (Date.now() < until) {
      const [row] = await db.$queryRaw`
        SELECT EXISTS (SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND usename = current_user
            AND wait_event_type = 'Lock' AND query LIKE '%UPDATE%ApiKey%') AS waiting`;
      if (row.waiting) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('Did not observe a waiting budget edit');
  });
  expect((await pending).status).toBe(409);
});

test('no probe or unbudgeted chat endpoint is exposed', async () => {
  await request(app).get('/probe').expect(404);
  await request(app).post('/v1/chat/completions').expect(404);
});
