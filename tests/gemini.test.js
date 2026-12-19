import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { generateGemini } from '../src/providers/gemini.js';

const model = 'gemini-3.1-flash-lite';
const env = { GEMINI_API_KEY: 'synthetic.test-credential' };
const input = { messages: [{ role: 'user', content: 'private-prompt' }] };
const candidate = { finishReason: 'STOP', content: { parts: [{ text: 'answer' }] } };
const body = { candidates: [candidate], modelVersion: model };
const mock = vi.fn();
const run = (options = {}) => generateGemini(input, { env, ...options });
const respond = (data, status = 200) => mock.mockResolvedValueOnce(Response.json(data, { status }));
beforeEach(() => {
  vi.stubGlobal('fetch', mock.mockReset());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('native request uses fixed endpoint, header authentication and Gemini turn mapping', async () => {
  respond(body);
  const messages = ['system', 'user', 'assistant', 'user'].map(role => ({ role, content: role }));
  await generateGemini({ messages, maxOutputTokens: 128 }, { env });
  const [url, init] = mock.mock.calls[0];
  expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent');
  expect(init.method).toBe('POST');
  expect(init.redirect).toBe('error');
  expect(init.headers['x-goog-api-key']).toBe(env.GEMINI_API_KEY);
  expect(JSON.parse(init.body)).toEqual({
    systemInstruction: { parts: [{ text: 'system' }] },
    contents: ['user', 'assistant', 'user'].map(content => ({
      role: content === 'assistant' ? 'model' : 'user', parts: [{ text: content }],
    })),
    generationConfig: { candidateCount: 1, maxOutputTokens: 128 },
  });
});

test('invalid roles, bounds, destinations and configuration never reach fetch', async () => {
  for (const data of [{ ...input, url: 'https://example.org' }, { ...input, maxOutputTokens: 1025 },
    { messages: [] }, { messages: Array(17).fill(input.messages[0]) },
    { messages: [{ role: 'user', content: ' '.repeat(4001) }] },
    ...['assistant', 'system', 'tool', 'user,user', 'user,assistant', 'user,system,user'].map(roles =>
      ({ messages: roles.split(',').map(role => ({ role, content: 'a' })) }))]) {
    await expect(generateGemini(data, { env })).rejects.toMatchObject({ code: 'PROVIDER_INVALID_REQUEST' });
  }
  for (const bad of [{}, { ...env, GEMINI_MODEL: '../other' }, { GEMINI_API_KEY: 'bad\nvalue' }]) {
    await expect(run({ env: bad })).rejects.toMatchObject({ code: 'PROVIDER_CONFIG_ERROR', fallbackEligible: false });
  }
  expect(mock).not.toHaveBeenCalled();
});

test('multiple parts exclude thoughts and capture accounting without exposing provider payloads', async () => {
  respond({ ...body, candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [
    { thought: true, text: 'hidden' }, { text: 'one ' }, { text: 'two', thoughtSignature: 'private' },
  ] } }], usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 200,
    candidatesTokenCount: 100, thoughtsTokenCount: 50, totalTokenCount: 1150 } });
  const result = await run();
  expect(result).toMatchObject({ provider: 'gemini', actualModel: model, configuredModel: model,
    finishReason: 'length', text: 'one two', estimatedCost: '0.0004300000', currency: 'USD',
    usage: { inputTokens: 1000, cachedInputTokens: 200, thinkingTokens: 50, outputTokens: 100, totalTokens: 1150 } });
  expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  expect(JSON.stringify(result)).not.toMatch(/hidden|private/);
  expect(JSON.parse(mock.mock.calls[0][1].body).generationConfig.maxOutputTokens).toBe(256);
});

test('unknown model, missing metadata and unpriced categories never invent costs', async () => {
  respond({ candidates: [candidate] });
  const result = await run();
  expect(result.actualModel).toBeNull();
  expect(result.finishReason).toBe('stop');
  expect(Object.values(result.usage).every(value => value === null)).toBe(true);
  const usageMetadata = { promptTokenCount: 2, candidatesTokenCount: 1, totalTokenCount: 3 };
  respond({ ...body, modelVersion: 'gemini-other', usageMetadata });
  expect(await run()).toMatchObject({ configuredModel: model, actualModel: 'gemini-other', estimatedCost: null });
  for (const extra of [{ toolUsePromptTokenCount: 1 }, { cachedContentTokenCount: -1 }]) {
    respond({ ...body, usageMetadata: { ...usageMetadata, ...extra } });
    expect((await run()).estimatedCost).toBeNull();
  }
});

test('prompt and candidate safety refusals are terminal even with partial text', async () => {
  for (const data of [{ promptFeedback: { blockReason: 'SAFETY' } },
    { candidates: [{ ...candidate, safetyRatings: [{ blocked: true }] }] },
    ...['SAFETY', 'SPII', 'RECITATION', 'PROHIBITED_CONTENT'].map(finishReason =>
      ({ candidates: [{ ...candidate, finishReason }] }))]) {
    respond({ ...data, usageMetadata: { promptTokenCount: 4 } });
    await expect(run()).rejects.toMatchObject({ code: 'PROVIDER_SAFETY_BLOCKED', fallbackEligible: false,
      usage: { inputTokens: 4 } });
  }
});

test('missing, malformed, thought-only and unexpected completions fail safely', async () => {
  mock.mockResolvedValueOnce(new Response('{'));
  const invalid = { code: 'PROVIDER_INVALID_RESPONSE', fallbackEligible: false };
  await expect(run()).rejects.toMatchObject(invalid);
  for (const data of [{}, { candidates: [] }, { candidates: [candidate, candidate] },
    { candidates: [{ ...candidate, finishReason: 'OTHER' }] },
    ...[[], [{ text: ' ' }], [{ thought: true, text: 'hidden' }], [{ functionCall: {} }]]
      .map(parts => ({ candidates: [{ ...candidate, content: { parts } }] }))]) {
    respond(data);
    await expect(run()).rejects.toMatchObject(invalid);
  }
});

test.each([[400, 'INVALID_REQUEST', false], [401, 'AUTH_ERROR', false], [403, 'AUTH_ERROR', false],
  [404, 'MODEL_UNAVAILABLE', false], [429, 'RATE_LIMITED', true], [500, 'UNAVAILABLE', true],
  [503, 'UNAVAILABLE', true], [501, 'HTTP_ERROR', false]])('HTTP %i classification and privacy', async (status, code, eligible) => {
  const log = vi.spyOn(console, 'log');
  const errorLog = vi.spyOn(console, 'error');
  respond({ error: { message: env.GEMINI_API_KEY + ' private-prompt' } }, status);
  const error = await run().catch(err => err);
  expect(error).toMatchObject({ code: 'PROVIDER_' + code, upstreamStatus: status, fallbackEligible: eligible });
  expect(JSON.stringify(error) + error.message).not.toMatch(/synthetic|private-prompt/);
  expect(log).not.toHaveBeenCalled();
  expect(errorLog).not.toHaveBeenCalled();
  expect(mock).toHaveBeenCalledTimes(1);
});

test('Google error details distinguish a rejected credential from a malformed request', async () => {
  respond({ error: { details: [{ reason: 'API_KEY_INVALID' }] } }, 400);
  await expect(run()).rejects.toMatchObject({ code: 'PROVIDER_AUTH_ERROR', fallbackEligible: false });
});

test('network errors discard exception text', async () => {
  mock.mockRejectedValueOnce(new TypeError(env.GEMINI_API_KEY));
  await expect(run()).rejects.toMatchObject({ message: 'PROVIDER_NETWORK_ERROR', fallbackEligible: true });
});

function waitForAbort(signal) {
  return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
}

test.each(['fetch', 'body'])('timeout aborts pending %s', async stage => {
  vi.useFakeTimers();
  mock.mockImplementationOnce((url, { signal }) => stage === 'body'
    ? { ok: true, status: 200, json: () => waitForAbort(signal) } : waitForAbort(signal));
  const assertion = expect(run()).rejects.toMatchObject({ code: 'PROVIDER_TIMEOUT', fallbackEligible: true });
  await vi.advanceTimersByTimeAsync(8000);
  await assertion;
  expect(mock.mock.calls[0][1].signal.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

test('caller cancellation and exhausted shared deadline are terminal', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  mock.mockImplementation((url, { signal }) => waitForAbort(signal));
  const pending = run({ signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: 'PROVIDER_CANCELLED', fallbackEligible: false });
  await expect(run({ deadlineAt: Date.now() - 1 })).rejects.toMatchObject({ code: 'PROVIDER_DEADLINE_EXCEEDED' });
  const assertion = expect(run({ deadlineAt: Date.now() + 50 })).rejects.toMatchObject({
    code: 'PROVIDER_DEADLINE_EXCEEDED', fallbackEligible: false });
  await vi.advanceTimersByTimeAsync(50);
  await assertion;
  expect(vi.getTimerCount()).toBe(0);
});

test('equal provider and overall limits leave no time for fallback', async () => {
  vi.useFakeTimers();
  mock.mockImplementationOnce((url, { signal }) => waitForAbort(signal));
  const assertion = expect(run({ env: { ...env, REQUEST_DEADLINE_MS: '8000' } }))
    .rejects.toMatchObject({ code: 'PROVIDER_DEADLINE_EXCEEDED', fallbackEligible: false });
  await vi.advanceTimersByTimeAsync(8000);
  await assertion;
});

test('a stalled 403 response body does not make authorization failure eligible', async () => {
  vi.useFakeTimers();
  mock.mockImplementationOnce((url, { signal }) => ({ status: 403, ok: false, json: () => waitForAbort(signal) }));
  const assertion = expect(run()).rejects.toMatchObject({ code: 'PROVIDER_AUTH_ERROR', fallbackEligible: false });
  await vi.advanceTimersByTimeAsync(8000);
  await assertion;
});
