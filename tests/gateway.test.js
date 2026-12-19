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
const build = (database = db, config = geminiEnv, limits) => createApp({ db: database, logger, adminKey, geminiEnv: config, limits });
// Let all ten contenders reach PostgreSQL in the two budget race tests.
const raceLimits = { MAX_CONCURRENT_REQUESTS_PER_KEY: 10 };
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
  const target = build(db, geminiEnv, raceLimits);
  const calls = await Promise.all(Array.from({ length: 10 }, () => chat(apiKey, input, target)));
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

const dual = { ...geminiEnv, FALLBACK_ENABLED: 'true', GROQ_API_KEY: 'synthetic-groq-test-secret' };
const secondary = {
  model: 'openai/gpt-oss-20b',
  choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'secondary answer', reasoning: 'private thought' } }],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15,
    prompt_tokens_details: { cached_tokens: 4 }, completion_tokens_details: { reasoning_tokens: 3 } },
};
const primaryError = (status = 429, extra = {}) => Response.json({
  error: { message: 'sensitive upstream detail' }, ...extra,
}, { status });
const runDual = (k, client = db, config = dual) => chat(k.apiKey, input, build(client, config));
const attemptOrder = log => log.attempts.sort((a, b) => a.attemptNumber - b.attemptNumber);

test('enabled fallback never runs after Gemini success', async () => {
  const k = await key();
  const res = await runDual(k).expect(200);
  expect(res.body.data.provider).toBe('gemini');
  expect(outbound).toHaveBeenCalledOnce();
  expect((await usage(k.id)).body.data).toMatchObject({ key: { usedRequests: 1 },
    logicalRequests: { total: 1, succeeded: 1 }, providerAttempts: { total: 1, succeeded: 1 } });
});

test('429 switches only after durable transition, reports serving cost and aggregates both snapshots', async () => {
  const k = await key();
  let before;
  outbound.mockResolvedValueOnce(primaryError(429, { modelVersion: model, usageMetadata: answer.usageMetadata }))
    .mockImplementationOnce(async () => {
      const [row] = await records(k.id);
      before = { status: row.status, attempts: attemptOrder(row) };
      return Response.json(secondary);
    });
  const res = await runDual(k).expect(200);
  expect(before).toMatchObject({ status: 'pending', attempts: [
    { status: 'failed', errorCode: 'PROVIDER_RATE_LIMITED', attemptNumber: 1 },
    { status: 'pending', provider: 'groq', attemptNumber: 2, estimatedCost: null },
  ] });
  expect(res.body.data).toMatchObject({ provider: 'groq', model: secondary.model, text: 'secondary answer',
    estimatedCost: '0.0000031800', usage: { inputTokens: 10, outputTokens: 5, thinkingTokens: 3 } });
  expect(outbound).toHaveBeenCalledTimes(2);
  expect(outbound.mock.calls.map(([url]) => new URL(url).hostname)).toEqual(['generativelanguage.googleapis.com', 'api.groq.com']);
  const report = (await usage(k.id).query({ limit: 1 }).expect(200)).body.data;
  expect(report).toMatchObject({ key: { usedRequests: 1 }, logicalRequests: { total: 1, succeeded: 1 },
    providerAttempts: { total: 2, failed: 1, succeeded: 1 }, knownEstimatedCost: '0.0004331800',
    unknownCostAttempts: 0, incompleteUsageAttempts: 0, nextCursor: null,
    knownTokens: { inputTokens: '1010', outputTokens: '105', cachedInputTokens: '204', thinkingTokens: '53', totalTokens: '1165' },
    history: [{ attemptCount: 2, knownEstimatedCost: '0.0004331800', unknownCostAttempts: 0,
      attempts: [{ provider: 'gemini' }, { provider: 'groq' }] }] });
  const [row] = await records(k.id);
  expect(attemptOrder(row).map(a => a.pricingSnapshot.provider)).toEqual(['gemini', 'groq']);
  for (const secret of [dual.GROQ_API_KEY, dual.GEMINI_API_KEY, k.apiKey, adminKey, 'sensitive upstream detail',
    'private thought', 'private question', 'secondary answer']) {
    expect((logs.join('') + JSON.stringify([report, row])).includes(secret)).toBe(false);
  }
});

test('timeout aborts primary, retains unknown cost and passes remaining deadline to Groq', async () => {
  const k = await key();
  let primarySignal;
  const timers = vi.spyOn(globalThis, 'setTimeout');
  try {
    outbound.mockImplementationOnce((url, { signal }) => {
      primarySignal = signal;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    }).mockResolvedValueOnce(Response.json(secondary));
    await runDual(k, db, { ...dual, PROVIDER_TIMEOUT_MS: 500, REQUEST_DEADLINE_MS: 900 }).expect(200);
    expect(primarySignal.aborted).toBe(true);
    expect(timers.mock.calls.some(([, ms]) => ms >= 250 && ms <= 400)).toBe(true);
  } finally {
    timers.mockRestore();
  }
  const report = (await usage(k.id)).body.data;
  expect(report).toMatchObject({ key: { usedRequests: 1 }, unknownCostAttempts: 1, knownEstimatedCost: '0.0000031800',
    history: [{ knownEstimatedCost: '0.0000031800', unknownCostAttempts: 1,
      attempts: [{ errorCode: 'PROVIDER_TIMEOUT', estimatedCost: null }, { status: 'succeeded' }] }] });
  expect(outbound).toHaveBeenCalledTimes(2);
});

test('two transient failures terminate after attempt two', async () => {
  const k = await key();
  outbound.mockRejectedValueOnce(new TypeError('network')).mockResolvedValueOnce(primaryError(503));
  const res = await runDual(k).expect(503);
  expect(res.body.error.code).toBe('ALL_PROVIDERS_FAILED');
  expect(res.headers['retry-after']).toBeUndefined();
  expect(outbound).toHaveBeenCalledTimes(2);
  expect((await usage(k.id)).body.data).toMatchObject({ key: { usedRequests: 1 },
    logicalRequests: { total: 1, failed: 1 }, providerAttempts: { total: 2, failed: 2 }, unknownCostAttempts: 2 });
});

test('disabled fallback, invalid configuration and terminal primary outcomes cannot dispatch Groq', async () => {
  const k = await key(9);
  await runDual(k, db, { ...dual, GROQ_API_KEY: '' }).expect(503);
  await runDual(k, db, { ...dual, GEMINI_MODEL: '../bad' }).expect(503);
  await chat(k.apiKey, { ...input, provider: 'groq' }, build(db, dual)).expect(400);
  await chat(adminKey, input, build(db, dual)).expect(401);
  expect(outbound).not.toHaveBeenCalled();
  for (const [response, status] of [[primaryError(400), 503], [primaryError(401), 503],
    [primaryError(404), 503], [Response.json({}), 502], [new Response('{'), 502],
    [Response.json({ promptFeedback: { blockReason: 'SAFETY' } }), 422],
    [primaryError(503, { promptFeedback: { blockReason: 'SAFETY' } }), 422]]) {
    outbound.mockResolvedValueOnce(response);
    await runDual(k).expect(status);
  }
  outbound.mockResolvedValueOnce(primaryError());
  await runDual(k, db, { ...dual, FALLBACK_ENABLED: 'false' }).expect(503);
  expect(outbound).toHaveBeenCalledTimes(8);
  expect(outbound.mock.calls.every(([url]) => url.includes('generativelanguage.googleapis.com'))).toBe(true);
  expect((await records(k.id)).every(r => r.attempts.length === 1)).toBe(true);
});

test.each(['primary update', 'secondary insert', 'final write'])('accounting rollback at %s prevents extra dispatch', async point => {
  const k = await key();
  const fail = () => { throw new Error('simulated database failure'); };
  const broken = db.$extends({ query: {
    providerAttempt: {
      update({ args, query }) {
        if (point === 'primary update' && args.where.requestId_attemptNumber.attemptNumber === 1) fail();
        return query(args);
      },
      create({ args, query }) {
        if (point === 'secondary insert' && args.data.attemptNumber === 2) fail();
        return query(args);
      },
    },
    usageLog: { update({ args, query }) { if (point === 'final write') fail(); return query(args); } },
  } });
  outbound.mockResolvedValueOnce(primaryError()).mockResolvedValueOnce(Response.json(secondary));
  const res = await runDual(k, broken).expect(503);
  expect(res.body.error.code).toBe('ACCOUNTING_UNAVAILABLE');
  expect(res.text).not.toContain('secondary answer');
  const final = point === 'final write';
  expect(outbound).toHaveBeenCalledTimes(final ? 2 : 1);
  const [row] = await records(k.id);
  expect(row.status).toBe('pending');
  expect(attemptOrder(row).map(a => a.status)).toEqual(final ? ['failed', 'pending'] : ['pending']);
  expect((await usage(k.id)).body.data.key.usedRequests).toBe(1);
});

test('ten simultaneous requests permit exactly one primary and one secondary', async () => {
  const k = await key();
  const target = build(db, dual, raceLimits);
  outbound.mockResolvedValueOnce(primaryError(500)).mockResolvedValueOnce(Response.json(secondary));
  const results = await Promise.all(Array.from({ length: 10 }, () => chat(k.apiKey, input, target)));
  expect(results.filter(r => r.status === 200 && r.body.data.provider === 'groq')).toHaveLength(1);
  expect(results.filter(r => r.status === 429 && r.body.error.code === 'BUDGET_EXHAUSTED')).toHaveLength(9);
  expect(outbound).toHaveBeenCalledTimes(2);
  expect((await usage(k.id)).body.data).toMatchObject({ key: { usedRequests: 1 },
    logicalRequests: { total: 1 }, providerAttempts: { total: 2 } });
});

test.each(['cancel', 'deadline'])('after pending Groq commit, %s is recorded without dispatch', async event => {
  const k = await key();
  const controller = new AbortController();
  let clock;
  let committed = 0;
  const gated = {
    providerAttempt: db.providerAttempt,
    async $transaction(work, options) {
      const result = await db.$transaction(work, options);
      if (++committed === 2) {
        if (event === 'cancel') controller.abort();
        else clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30000);
      }
      return result;
    },
  };
  outbound.mockResolvedValueOnce(primaryError());
  try {
    await expect(completeChat({ db: gated, logger, env: dual, signal: controller.signal, input,
      identity: { apiKeyId: k.id, requestId: randomUUID(), startedAt: new Date() } }))
      .rejects.toMatchObject({ status: event === 'cancel' ? 503 : 504 });
  } finally {
    clock?.mockRestore();
  }
  expect(outbound).toHaveBeenCalledOnce();
  const [row] = await records(k.id);
  expect(row.status).toBe('failed');
  expect(attemptOrder(row)[1]).toMatchObject({ status: 'failed', latencyMs: null, estimatedCost: null,
    errorCode: event === 'cancel' ? 'NOT_DISPATCHED_CANCELLED' : 'NOT_DISPATCHED_DEADLINE' });
});

test.each([1, 2])('HTTP disconnect during attempt %i aborts the active provider and stops routing', async n => {
  const k = await key();
  const started = Promise.withResolvers();
  if (n === 2) outbound.mockResolvedValueOnce(primaryError());
  outbound.mockImplementationOnce((url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    started.resolve(signal);
  }));
  const server = build(db, dual).listen(0, '127.0.0.1');
  try {
    const call = request(server).post('/v1/chat/completions').set('Authorization', 'Bearer ' + k.apiKey).send(input);
    call.end(() => {});
    const signal = await started.promise;
    call.abort();
    await vi.waitFor(async () => {
      expect(signal.aborted).toBe(true);
      const [row] = await records(k.id);
      expect(row.status).toBe('failed');
      expect(attemptOrder(row).at(-1).errorCode).toBe('PROVIDER_CANCELLED');
    }, { timeout: 2000 });
    expect(outbound).toHaveBeenCalledTimes(n);
  } finally {
    server.close();
  }
});

test('insufficient remaining time skips the transition entirely', async () => {
  const k = await key();
  outbound.mockResolvedValueOnce(primaryError());
  await runDual(k, db, { ...dual, REQUEST_DEADLINE_MS: 200 }).expect(503);
  expect(outbound).toHaveBeenCalledOnce();
  expect((await records(k.id))[0].attempts).toHaveLength(1);
});

test('unexpected exceptions and overall deadline expiry cannot trigger a switch', async () => {
  const k = await key(2);
  outbound.mockRejectedValueOnce(new Error('unexpected failure'));
  await runDual(k).expect(502);
  outbound.mockImplementationOnce((url, { signal }) => new Promise((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason))));
  await runDual(k, db, { ...dual, REQUEST_DEADLINE_MS: 350 }).expect(504);
  expect(outbound).toHaveBeenCalledTimes(2);
  expect((await records(k.id)).every(r => r.attempts.length === 1)).toBe(true);
});

test('secondary timeout remains a timeout without a retry', async () => {
  const k = await key();
  outbound.mockResolvedValueOnce(primaryError()).mockImplementationOnce((url, { signal }) =>
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
  const response = await runDual(k, db, { ...dual, PROVIDER_TIMEOUT_MS: 25 }).expect(504);
  expect(response.body.error.code).toBe('PROVIDER_TIMEOUT');
  expect(outbound).toHaveBeenCalledTimes(2);
  expect(attemptOrder((await records(k.id))[0])[1].errorCode).toBe('PROVIDER_TIMEOUT');
});

// Phase 7 uses real test-database admission and the same mocked transport as the races above.
const single = { MAX_CONCURRENT_REQUESTS_PER_KEY: 1, MAX_CONCURRENT_INFERENCE_REQUESTS: 1 };
const send = (target, k) => chat(k.apiKey, input, target);
async function unused(k) {
  expect(await records(k.id)).toEqual([]);
  expect((await usage(k.id)).body.data.key.usedRequests).toBe(0);
}

test('configured issuance ceiling applies to both writes and still allows disabling older keys', async () => {
  const target = build(db, geminiEnv, { MAX_KEY_REQUEST_LIMIT: 3 });
  const create = requestLimit => request(target).post('/admin/keys').set('Authorization', 'Bearer ' + adminKey)
    .send({ name: 'ceiling', requestLimit });
  await create(4).expect(400, /REQUEST_LIMIT_EXCEEDED/);
  const k = (await create(3).expect(201)).body.data;
  ids.push(k.id);
  const patch = (id, changes) => request(target).patch('/admin/keys/' + id)
    .set('Authorization', 'Bearer ' + adminKey).send(changes);
  await patch(k.id, { requestLimit: 4 }).expect(400, /REQUEST_LIMIT_EXCEEDED/);
  await patch(k.id, { requestLimit: 3 }).expect(200);
  const old = await key(5);
  expect((await patch(old.id, { isActive: false }).expect(200)).body.data.requestLimit).toBe(5);
});

test('only authenticated valid chat counts, fixed windows reset and keys stay independent', async () => {
  let now = 0;
  const target = createApp({ db, logger, adminKey, geminiEnv, now: () => now,
    limits: { KEY_RATE_LIMIT_REQUESTS: 1, KEY_RATE_LIMIT_WINDOW_MS: 1500 } });
  const a = await key(3), b = await key();
  await chat(a.apiKey, {}, target).expect(400);
  await send(target, a).expect(200);
  now = 499;
  await send(target, a).expect(429, /RATE_LIMIT_EXCEEDED/).expect('Retry-After', '2');
  expect(outbound).toHaveBeenCalledOnce();
  expect(await records(a.id)).toHaveLength(1);
  expect((await usage(a.id)).body.data.key.usedRequests).toBe(1);
  await send(target, b).expect(200);
  now = 1500;
  await send(target, a).expect(200);
});

test('two in flight per key, a third denied before admission, independent key allowed', async () => {
  const target = build(), a = await key(4), b = await key();
  const gate = Promise.withResolvers(), ready = Promise.withResolvers();
  let running = 0;
  const hold = async () => {
    if (++running === 2) ready.resolve();
    await gate.promise;
    return Response.json(answer);
  };
  outbound.mockImplementationOnce(hold).mockImplementationOnce(hold);
  const runningCalls = Promise.all([send(target, a), send(target, a)]);
  try {
    await ready.promise;
    await send(target, a).expect(429, /KEY_CONCURRENCY_EXCEEDED/);
    expect(outbound).toHaveBeenCalledTimes(2);
    expect(await records(a.id)).toHaveLength(2);
    expect((await usage(a.id)).body.data.key.usedRequests).toBe(2);
    await send(target, b).expect(200);
  } finally {
    gate.resolve();
    expect((await runningCalls).map(r => r.status)).toEqual([200, 200]);
  }
  await send(target, a).expect(200);
});

test('one permit covers fallback and global overload never reserves budget', async () => {
  const target = build(db, dual, single), a = await key(), b = await key();
  const gate = Promise.withResolvers(), ready = Promise.withResolvers();
  outbound.mockResolvedValueOnce(primaryError()).mockImplementationOnce(async () => {
    ready.resolve();
    await gate.promise;
    return Response.json(secondary);
  });
  const first = send(target, a).then(r => r);
  try {
    await ready.promise;
    await send(target, a).expect(429, /KEY_CONCURRENCY_EXCEEDED/);
    const rejected = await send(target, b).expect(503, /GATEWAY_OVERLOADED/);
    expect(rejected.headers['retry-after']).toBeUndefined();
    await unused(b);
    expect(outbound).toHaveBeenCalledTimes(2);
  } finally {
    gate.resolve();
    expect((await first).body.data.provider).toBe('groq');
  }
  expect((await usage(a.id)).body.data).toMatchObject({ key: { usedRequests: 1 }, providerAttempts: { total: 2 } });
  await send(target, b).expect(200);
});

test('provider, unexpected and budget failures release permits, budget rejections count for rate', async () => {
  const target = build(db, geminiEnv, { ...single, KEY_RATE_LIMIT_REQUESTS: 3 });
  const a = await key(2), b = await key();
  outbound.mockResolvedValueOnce(primaryError()).mockRejectedValueOnce(new Error('private failure'));
  await send(target, a).expect(503);
  await send(target, a).expect(502, /PROVIDER_INVALID_RESPONSE/);
  await send(target, a).expect(429, /BUDGET_EXHAUSTED/);
  await send(target, a).expect(429, /RATE_LIMIT_EXCEEDED/);
  await send(target, b).expect(200);
});

test('unexpected admission exception releases both permits and rolls back the budget', async () => {
  let fail = true;
  const client = db.$extends({ query: { usageLog: { create({ args, query }) {
    if (fail) { fail = false; throw new Error('unexpected insert failure'); }
    return query(args);
  } } } });
  const target = build(client, geminiEnv, single), a = await key();
  await send(target, a).expect(500, /INTERNAL_ERROR/);
  await unused(a);
  expect(outbound).not.toHaveBeenCalled();
  await send(target, a).expect(200);
});

test('provider deadline frees both permits before the next request', async () => {
  const target = build(db, { ...geminiEnv, REQUEST_DEADLINE_MS: 500 }, single);
  const a = await key(2);
  outbound.mockImplementationOnce((url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  await send(target, a).expect(504, /PROVIDER_DEADLINE_EXCEEDED/);
  await send(target, a).expect(200);
});

test('accounting rollback releases both permits', async () => {
  let fail = true;
  const client = db.$extends({ query: { usageLog: { update({ args, query }) {
    if (fail) { fail = false; throw new Error('database failure'); }
    return query(args);
  } } } });
  const target = build(client, geminiEnv, single), a = await key(2);
  await send(target, a).expect(503, /ACCOUNTING_UNAVAILABLE/);
  await send(target, a).expect(200);
});

test('HTTP cancellation frees capacity after durable failure', async () => {
  const target = build(db, geminiEnv, single), a = await key(2);
  const call = send(target, a);
  outbound.mockImplementationOnce((url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    call.abort();
  }));
  call.end(() => {});
  await vi.waitFor(async () => expect((await records(a.id))[0]?.status).toBe('failed'));
  await send(target, a).expect(200);
});

test('unsupported media, duplicate credentials and non-chat paths never reach providers', async () => {
  const a = await key();
  const token = 'Bearer ' + a.apiKey;
  const post = () => request(app).post('/v1/chat/completions');
  await post().set('Authorization', token).type('text').send('invalid').expect(415);
  await post().set('Authorization', [token, token]).send(input).expect(401);
  await post().set('Authorization', token).type('json').send('{').expect(400);
  await request(app).post('/v1/completions').send(input).expect(404);
  await unused(a);
  expect(outbound).not.toHaveBeenCalled();
});
