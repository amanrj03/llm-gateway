import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv as readVariables } from 'node:util';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createDatabase } from '../src/lib/prisma.js';
import { createLogger } from '../src/lib/logger.js';
import { createKey, updateKey } from '../src/modules/keys/keys.service.js';
import { admitRequest } from '../src/modules/budget/budget.service.js';
import { textRates } from '../src/config/pricing.js';
import { completeChat } from '../src/modules/chat/chat.service.js';

const env = parseEnv({ ...readVariables(readFileSync('.env.test', 'utf8')), NODE_ENV: 'test' });
const db = createDatabase(env.DATABASE_URL);
const observer = createDatabase(env.DATABASE_URL);
const adminKey = 'adm_' + randomBytes(32).toString('hex');
const model = 'gemini-3.1-flash-lite';
const geminiEnv = { GEMINI_API_KEY: 'private-test-credential', GEMINI_MODEL: model };
const logs = [];
const logger = createLogger('info', { write: line => logs.push(line) });
const build = (database = db, config = geminiEnv) => createApp({ db: database, logger, adminKey, geminiEnv: config });
const app = build();
const ids = [];
const outbound = vi.fn();
const input = { messages: [{ role: 'user', content: 'private question' }] };
const answer = {
  modelVersion: model, candidates: [{ finishReason: 'STOP', content: { parts: [
    { thought: true, text: 'private reasoning' }, { text: 'private answer' },
  ] } }],
  usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100, cachedContentTokenCount: 200,
    thoughtsTokenCount: 50, totalTokenCount: 1150 },
};
beforeAll(async () => {
  for (const client of [db, observer]) {
    const [row] = await client.$queryRaw`SELECT current_database() AS name`;
    if (row.name !== 'rentok_test') throw new Error('Wrong database');
  }
});
beforeEach(() => {
  logs.length = 0;
  vi.stubGlobal('fetch', outbound.mockReset().mockImplementation(async () => Response.json(answer)));
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  try {
    if (ids.length) await db.$transaction([
      db.providerAttempt.deleteMany({ where: { request: { apiKeyId: { in: ids } } } }),
      db.usageLog.deleteMany({ where: { apiKeyId: { in: ids } } }),
      db.apiKey.deleteMany({ where: { id: { in: ids } } }),
    ]);
  } finally {
    await Promise.all([db.$disconnect(), observer.$disconnect()]);
  }
});
async function key(requestLimit = 1) {
  const result = await createKey(db, { name: 'gateway fixture', requestLimit });
  ids.push(result.id);
  return result;
}
function chat(token, payload = input, target = app) {
  const call = request(target).post('/v1/chat/completions');
  if (token) call.set('Authorization', 'Bearer ' + token);
  return call.send(payload);
}
const usage = id => request(app).get('/admin/usage/' + id).set('Authorization', 'Bearer ' + adminKey);
const records = id => observer.usageLog.findMany({ where: { apiKeyId: id }, include: { attempts: true } });

test('committed intent precedes fetch, exact outcomes precede delivery and private data stays out', async () => {
  const { apiKey, id } = await key();
  let pending;
  outbound.mockImplementationOnce(async () => {
    pending = await records(id);
    return Response.json(answer);
  });
  const res = await chat(apiKey).set('X-Request-Id', 'forged').expect(200);
  expect(pending).toMatchObject([{ requestId: res.body.requestId, status: 'pending', attempts: [
    { attemptNumber: 1, provider: 'gemini', configuredModel: model, status: 'pending' },
  ] }]);
  expect(res.body.requestId).not.toBe('forged');
  expect(res.body.data).toMatchObject({ text: 'private answer', model, estimatedCost: '0.0004300000',
    usage: { inputTokens: 1000, outputTokens: 100, totalTokens: 1150, thinkingTokens: 50, cachedInputTokens: 200 } });
  expect(res.text).not.toMatch(/reasoning|pricingSnapshot|upstreamStatus/);
  const [log] = await records(id);
  expect(log.status).toBe('succeeded');
  expect(log.completedAt).toBeInstanceOf(Date);
  expect(log.attempts[0]).toMatchObject({ ...res.body.data.usage, status: 'succeeded', actualModel: model,
    pricingSnapshot: { model, perMillion: { input: '0.250', output: '1.500', cachedInput: '0.025' } } });
  expect(log.attempts[0].estimatedCost.toFixed(10)).toBe('0.0004300000');
  const report = await usage(id).expect(200);
  const stored = JSON.stringify(log) + logs.join('') + report.text;
  for (const value of [apiKey, adminKey, geminiEnv.GEMINI_API_KEY, 'private question', 'private answer', 'private reasoning', 'keyHash']) {
    expect(stored.includes(value)).toBe(false);
  }
  expect(report.body.data.key).toMatchObject({ usedRequests: 1, remainingRequests: 0 });
  expect(outbound).toHaveBeenCalledOnce();
});

test('production chat rejects unauthorized, revoked, invalid and unsupported inputs before reservation', async () => {
  const { id, apiKey } = await key();
  for (const token of [undefined, 'bad', adminKey]) await chat(token).expect(401);
  for (const field of ['model', 'url', 'requestId', 'requestLimit', 'usageLogId', 'apiKey', 'pricing']) {
    await chat(apiKey, { ...input, [field]: 'x' }).expect(400);
  }
  await chat(apiKey, { messages: [] }).expect(400);
  await chat(apiKey, { payload: 'a'.repeat(33000) }).expect(413);
  await chat(apiKey, input, build(db, {})).expect(503);
  await updateKey(db, id, { isActive: false });
  await chat(apiKey).expect(401);
  expect((await usage(id)).body.data.key.usedRequests).toBe(0);
  expect(await records(id)).toHaveLength(0);
  expect(outbound).not.toHaveBeenCalled();
});

test('ten concurrent HTTP requests spend exactly one unit and create one attempt', async () => {
  const { id, apiKey } = await key();
  const calls = await Promise.all(Array.from({ length: 10 }, () => chat(apiKey)));
  expect(calls.filter(r => r.status === 200)).toHaveLength(1);
  expect(calls.filter(r => r.status === 429 && r.body.error.code === 'BUDGET_EXHAUSTED')).toHaveLength(9);
  expect(outbound).toHaveBeenCalledOnce();
  expect((await usage(id)).body.data).toMatchObject({
    key: { usedRequests: 1 }, logicalRequests: { total: 1, succeeded: 1 }, providerAttempts: { total: 1, succeeded: 1 },
  });
});

test.each([[429, 503, 'RATE_LIMITED'], [503, 503, 'UNAVAILABLE'], [403, 503, 'AUTH_ERROR'],
  [200, 502, 'INVALID_RESPONSE'], [200, 422, 'SAFETY_BLOCKED'], [200, 504, 'TIMEOUT']])(
  'failed response %i maps to %i and records %s', async (status, expected, kind) => {
    const { apiKey, id } = await key();
    const safety = kind === 'SAFETY_BLOCKED';
    const timeout = kind === 'TIMEOUT';
    if (timeout) {
      outbound.mockImplementationOnce((url, { signal }) =>
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
    } else {
      outbound.mockResolvedValueOnce(Response.json(safety
        ? { ...answer, promptFeedback: { blockReason: 'SAFETY' } }
        : { error: { message: 'sensitive upstream detail' } }, { status }));
    }
    const res = await chat(apiKey, input, timeout ? build(db, { ...geminiEnv, PROVIDER_TIMEOUT_MS: 15 }) : app).expect(expected);
    expect(res.text + logs.join('')).not.toMatch(/sensitive upstream detail|private answer/);
    expect(res.headers['retry-after']).toBeUndefined();
    const [log] = await records(id);
    expect(log.status).toBe('failed');
    expect(log.attempts[0]).toMatchObject({ status: 'failed', errorCode: 'PROVIDER_' + kind, inputTokens: safety ? 1000 : null });
    if (safety) expect(log.attempts[0].estimatedCost.toFixed(10)).toBe('0.0004300000');
    else expect(log.attempts[0].estimatedCost).toBeNull();
    await chat(apiKey).expect(429);
    expect(outbound).toHaveBeenCalledOnce();
  });

test('failed pending insert blocks dispatch, retains charge and marks logical failure', async () => {
  const { id, apiKey } = await key();
  const broken = db.$extends({ query: { providerAttempt: { create() { throw new Error('insert failure'); } } } });
  await chat(apiKey, input, build(broken)).expect(503);
  expect(outbound).not.toHaveBeenCalled();
  expect((await usage(id)).body.data).toMatchObject({
    key: { usedRequests: 1 }, logicalRequests: { failed: 1 }, providerAttempts: { total: 0 },
  });
});

test('logical finalization failure rolls back the preceding attempt update and withholds text', async () => {
  const { id, apiKey } = await key();
  const broken = db.$extends({ query: { usageLog: { update() { throw new Error('final write failure'); } } } });
  const res = await chat(apiKey, input, build(broken)).expect(503);
  expect(res.body.error.code).toBe('ACCOUNTING_UNAVAILABLE');
  expect(res.text).not.toMatch(/private answer|final write/);
  expect(outbound).toHaveBeenCalledOnce();
  const [log] = await records(id);
  expect(log).toMatchObject({ status: 'pending', completedAt: null, attempts: [
    { status: 'pending', estimatedCost: null, inputTokens: null, pricingSnapshot: null },
  ] });
  expect((await usage(id)).body.data).toMatchObject({
    key: { usedRequests: 1 }, logicalRequests: { pending: 1 }, providerAttempts: { pending: 1 }, unknownCostAttempts: 1,
  });
});

test('admin history requires admin credentials, valid key and bounded query', async () => {
  const { id, apiKey } = await key();
  const path = '/admin/usage/' + id;
  await request(app).get(path).expect(401);
  await request(app).get(path).set('Authorization', 'Bearer ' + apiKey).expect(401);
  await usage(randomUUID()).expect(404);
  await usage('invalid').expect(400);
  await usage(id).query({ limit: 51 }).expect(400);
  await usage(id).query({ after: randomUUID() }).expect(400);
});

test('deadline exhausted after durable intent prevents fetch and preserves admission', async () => {
  const { id, apiKey } = await key();
  let clock;
  const delayed = db.$extends({ query: { providerAttempt: {
    async create({ args, query }) {
      const row = await query(args);
      clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30000);
      return row;
    },
  } } });
  try {
    await chat(apiKey, input, build(delayed)).expect(504);
  } finally {
    clock?.mockRestore();
  }
  expect(outbound).not.toHaveBeenCalled();
  expect(await records(id)).toMatchObject([{ status: 'failed', attempts: [
    { errorCode: 'PROVIDER_DEADLINE_EXCEEDED', estimatedCost: null },
  ] }]);
});

test('caller cancellation during execution still finalizes unknown cost without a refund', async () => {
  const { id } = await key();
  const controller = new AbortController();
  outbound.mockImplementationOnce(async (url, { signal }) => {
    controller.abort();
    signal.throwIfAborted();
  });
  await expect(completeChat({
    db, logger, env: geminiEnv, signal: controller.signal,
    identity: { requestId: randomUUID(), apiKeyId: id, startedAt: new Date() }, input,
  })).rejects.toMatchObject({ status: 503 });
  expect((await usage(id)).body.data).toMatchObject({
    key: { usedRequests: 1 }, logicalRequests: { failed: 1 },
    history: [{ attempts: [{ errorCode: 'PROVIDER_CANCELLED', estimatedCost: null }] }],
  });
});

test('pending insert and recovery write failures leave a visible pending request', async () => {
  const { id, apiKey } = await key();
  const fail = () => { throw new Error('offline'); };
  const broken = db.$extends({ query: { providerAttempt: { create: fail }, usageLog: { updateMany: fail } } });
  await chat(apiKey, input, build(broken)).expect(503);
  expect(outbound).not.toHaveBeenCalled();
  expect((await usage(id)).body.data).toMatchObject({
    key: { usedRequests: 1 }, logicalRequests: { pending: 1 }, providerAttempts: { total: 0 },
  });
});

test('HTTP client disconnect aborts fetch but permits durable finalization', async () => {
  const { id, apiKey } = await key();
  const started = Promise.withResolvers();
  outbound.mockImplementationOnce((url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    started.resolve(signal);
  }));
  const server = app.listen(0, '127.0.0.1');
  try {
    const call = request(server).post('/v1/chat/completions').set('Authorization', 'Bearer ' + apiKey).send(input);
    call.end(() => {});
    const signal = await started.promise;
    call.abort();
    await vi.waitFor(async () => {
      expect(signal.aborted).toBe(true);
      const [log] = await records(id);
      expect(log).toMatchObject({ status: 'failed', attempts: [{ errorCode: 'PROVIDER_CANCELLED' }] });
    }, { timeout: 2000 });
  } finally {
    server.close();
  }
});

test('new count constraints reject negatives without enforcing a universal total', async () => {
  const { id } = await key();
  const { requestId } = await admitRequest(db, { apiKeyId: id, requestId: randomUUID() });
  const data = { requestId, attemptNumber: 1, provider: 'fixture', configuredModel: 'other' };
  for (const field of ['thinkingTokens', 'cachedInputTokens', 'totalTokens']) {
    await expect(db.providerAttempt.create({ data: { ...data, [field]: -1 } })).rejects.toThrow(/constraint/i);
  }
  await db.providerAttempt.create({ data: { ...data, inputTokens: 2, outputTokens: 1, totalTokens: 10 } });
});

test('mixed attempts do not multiply requests, reprice history or conflate zero with unknown', async () => {
  const { id, apiKey } = await key(3);
  await chat(apiKey).expect(200);
  const [first] = await records(id);
  const snapshot = first.attempts[0].pricingSnapshot;
  await db.providerAttempt.create({ data: {
    requestId: first.requestId, attemptNumber: 2, provider: 'fixture', configuredModel: 'other',
    status: 'failed', inputTokens: 2, estimatedCost: '0.0000000001',
  } });
  outbound.mockResolvedValueOnce(Response.json({ ...answer, usageMetadata: {
    promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0,
  } }));
  await chat(apiKey).expect(200);
  await admitRequest(db, { apiKeyId: id, requestId: randomUUID() }).then(log =>
    db.providerAttempt.create({ data: { requestId: log.requestId, attemptNumber: 1, provider: 'fixture', configuredModel: 'other' } }));
  const separate = await key();
  await chat(separate.apiKey).expect(200);
  const original = textRates[model].input;
  try {
    textRates[model].input = 999n;
    const { data } = (await usage(id).query({ limit: 1 }).expect(200)).body;
    expect(data).toMatchObject({
      logicalRequests: { total: 3, succeeded: 2, pending: 1, failed: 0 },
      providerAttempts: { total: 4, succeeded: 2, failed: 1, pending: 1 },
      knownEstimatedCost: '0.0004300001', unknownCostAttempts: 1, incompleteUsageAttempts: 3,
      knownTokens: { inputTokens: '1002', outputTokens: '100', thinkingTokens: '50', cachedInputTokens: '200', totalTokens: '1150' },
    });
    expect(data.history).toHaveLength(1);
    const page = (await usage(id).query({ after: data.nextCursor }).expect(200)).body.data;
    expect(page.history).toHaveLength(2);
    expect(page.nextCursor).toBeNull();
    expect(new Set([...data.history, ...page.history].map(r => r.requestId)).size).toBe(3);
    expect([...data.history, ...page.history].flatMap(r => r.attempts).some(a => a.estimatedCost === '0.0000000000')).toBe(true);
    expect((await db.providerAttempt.findUnique({ where: {
      requestId_attemptNumber: { requestId: first.requestId, attemptNumber: 1 },
    } })).pricingSnapshot).toEqual(snapshot);
  } finally {
    textRates[model].input = original;
  }
});
