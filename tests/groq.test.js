import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { generateGroq } from '../src/providers/groq.js';
import { parseFallback, parseServerEnv } from '../src/config/env.js';
import { estimateCost } from '../src/lib/token-cost.js';

const model = 'openai/gpt-oss-20b';
const env = { GROQ_API_KEY: 'synthetic-testing-groq' };
const input = { messages: ['system', 'user', 'assistant', 'user'].map(role => ({ role, content: role })), maxOutputTokens: 64 };
const answer = {
  model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'answer', reasoning: 'hidden' } }],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15,
    prompt_tokens_details: { cached_tokens: 4 }, completion_tokens_details: { reasoning_tokens: 3 } },
};
const fetchMock = vi.fn();
const run = options => generateGroq(input, { env, ...options });
beforeEach(() => vi.stubGlobal('fetch', fetchMock.mockReset()));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('fallback defaults off and startup rejects invalid enabled configuration', () => {
  expect(parseFallback({})).toEqual({ FALLBACK_ENABLED: 'false' });
  const base = { DATABASE_URL: 'postgresql://localhost/rentok_dev', ADMIN_API_KEY: 'adm_' + '0123456789abcdef'.repeat(4),
    FALLBACK_ENABLED: 'true' };
  expect(() => parseServerEnv(base)).toThrow('GROQ_API_KEY');
  expect(() => parseServerEnv({ ...base, ...env, GROQ_MODEL: 'https://bad.invalid' })).toThrow('GROQ_MODEL');
  expect(() => parseServerEnv({ ...base, FALLBACK_ENABLED: 'yes' })).toThrow('FALLBACK_ENABLED');
  expect(parseServerEnv({ ...base, ...env }).GROQ_MODEL).toBe(model);
});

test('fixed trusted origin, bearer auth, roles, cap and separate reasoning', async () => {
  fetchMock.mockResolvedValueOnce(Response.json(answer));
  const result = await run();
  const [url, options] = fetchMock.mock.calls[0];
  expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
  expect(options).toMatchObject({ redirect: 'error', method: 'POST', headers: { Authorization: 'Bearer ' + env.GROQ_API_KEY } });
  expect(JSON.parse(options.body)).toEqual({ model, messages: input.messages, max_completion_tokens: 64,
    stream: false, include_reasoning: false, reasoning_effort: 'low' });
  expect(result).toMatchObject({ provider: 'groq', configuredModel: model, actualModel: model, text: 'answer',
    finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 4, thinkingTokens: 3, totalTokens: 15 },
    estimatedCost: '0.0000031800', pricingSnapshot: { provider: 'groq', model, verified: '2026-12-19',
      perMillion: { input: '0.170', cachedInput: '0.090', output: '0.360' } } });
  expect(JSON.stringify(result)).not.toMatch(/hidden|synthetic-testing/);
});

test('Groq zero, unknown, cached and reasoning counts retain their own meanings', async () => {
  const usage = { inputTokens: 1, outputTokens: 1 };
  expect(estimateCost(model, usage)).toBe('0.0000005300');
  expect(estimateCost(model, { ...usage, thinkingTokens: 1 })).toBe('0.0000005300');
  expect(estimateCost(model, { ...usage, thinkingTokens: 2 })).toBeNull();
  expect(estimateCost('openai/gpt-oss-120b', { ...usage, cachedInputTokens: 1 })).toBe('0.0000008800');
  expect(estimateCost(model, { inputTokens: 0, outputTokens: 0 })).toBe('0.0000000000');
  fetchMock.mockResolvedValueOnce(Response.json({ ...answer, usage: undefined }));
  expect(await run()).toMatchObject({ estimatedCost: null, usage: { inputTokens: null, thinkingTokens: null } });
  fetchMock.mockResolvedValueOnce(Response.json({ ...answer, model: 'openai/unknown' }));
  expect(await run()).toMatchObject({ actualModel: 'openai/unknown', estimatedCost: null });
  fetchMock.mockResolvedValueOnce(Response.json({ ...answer, usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 9 } }));
  expect((await run()).estimatedCost).toBeNull();
});

test('reject client overrides before sending', async () => {
  await expect(generateGroq({ ...input, url: 'https://invalid' }, { env })).rejects.toMatchObject({ code: 'PROVIDER_INVALID_REQUEST' });
  await expect(run({ env: {} })).rejects.toMatchObject({ code: 'PROVIDER_CONFIG_ERROR' });
  expect(fetchMock).not.toHaveBeenCalled();
});

test('only visible assistant text with supported finish states is accepted', async () => {
  fetchMock.mockResolvedValueOnce(new Response('{'));
  await expect(run()).rejects.toMatchObject({ code: 'PROVIDER_INVALID_RESPONSE' });
  for (const choices of [[], [{}], ...['', ' ', '<think>private</think>'].map(content =>
    [{ finish_reason: 'stop', message: { role: 'assistant', content } }])]) {
    fetchMock.mockResolvedValueOnce(Response.json({ choices }));
    await expect(run()).rejects.toMatchObject({ code: 'PROVIDER_INVALID_RESPONSE' });
  }
  fetchMock.mockResolvedValueOnce(Response.json({ choices: [{ message: { refusal: 'blocked' }, finish_reason: 'stop' }] }));
  await expect(run()).rejects.toMatchObject({ code: 'PROVIDER_SAFETY_BLOCKED' });
  fetchMock.mockResolvedValueOnce(Response.json({ choices: [{ ...answer.choices[0], finish_reason: 'length' }] }));
  expect((await run()).finishReason).toBe('length');
});

test.each([[400, 'INVALID_REQUEST'], [401, 'AUTH_ERROR'], [403, 'AUTH_ERROR'], [404, 'MODEL_UNAVAILABLE'],
  [429, 'RATE_LIMITED'], [500, 'UNAVAILABLE'], [503, 'UNAVAILABLE']])('error %i is sanitized', async (status, kind) => {
  fetchMock.mockResolvedValueOnce(Response.json({ error: { message: env.GROQ_API_KEY } }, { status }));
  const failure = await run().catch(error => error);
  expect(failure).toMatchObject({ code: 'PROVIDER_' + kind, upstreamStatus: status });
  expect(JSON.stringify(failure) + failure.message).not.toContain(env.GROQ_API_KEY);
  expect(fetchMock).toHaveBeenCalledOnce();
});

const wait = signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
test.each(['request', 'body'])('timeout aborts pending %s and removes timer', async stage => {
  vi.useFakeTimers();
  fetchMock.mockImplementationOnce((url, { signal }) => stage === 'body'
    ? { status: 200, json: () => wait(signal) } : wait(signal));
  const check = expect(run()).rejects.toMatchObject({ code: 'PROVIDER_TIMEOUT' });
  await vi.advanceTimersByTimeAsync(8000);
  await check;
  expect(vi.getTimerCount()).toBe(0);
});

test('network failure, cancellation and remaining time are distinct', async () => {
  vi.useFakeTimers();
  fetchMock.mockRejectedValueOnce(new TypeError(env.GROQ_API_KEY));
  await expect(run()).rejects.toMatchObject({ code: 'PROVIDER_NETWORK_ERROR' });
  fetchMock.mockImplementation((url, { signal }) => wait(signal));
  const controller = new AbortController();
  const call = run({ signal: controller.signal });
  controller.abort();
  await expect(call).rejects.toMatchObject({ code: 'PROVIDER_CANCELLED' });
  const check = expect(run({ deadlineAt: Date.now() + 300 })).rejects.toMatchObject({ code: 'PROVIDER_DEADLINE_EXCEEDED' });
  await vi.advanceTimersByTimeAsync(300);
  await check;
});
