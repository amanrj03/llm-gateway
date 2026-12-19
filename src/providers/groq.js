import { groqConfig } from '../config/env.js';
import { pricingSnapshot } from '../config/pricing.js';
import { estimateCost } from '../lib/token-cost.js';
import { chatRequest, emptyUsage } from './provider-contract.js';
import { ProviderError, groqHttpError } from './provider-errors.js';
import { postJson } from './provider-http.js';

function accounting(body, meta) {
  const model = body?.model;
  if (typeof model === 'string' && /^openai\/[a-z0-9.-]{1,100}$/.test(model)) meta.actualModel = model;
  const raw = body?.usage;
  if (!raw) return;
  const counts = {
    inputTokens: raw.prompt_tokens, outputTokens: raw.completion_tokens,
    thinkingTokens: raw.completion_tokens_details?.reasoning_tokens,
    cachedInputTokens: raw.prompt_tokens_details?.cached_tokens, totalTokens: raw.total_tokens,
  };
  let valid = true;
  for (const [field, n] of Object.entries(counts)) {
    if (n == null) continue;
    if (Number.isInteger(n) && n >= 0 && n <= 2147483647) meta.usage[field] = n;
    else valid = false;
  }
  if (valid) meta.estimatedCost = estimateCost(meta.actualModel, meta.usage);
  if (meta.estimatedCost !== null) meta.pricingSnapshot = pricingSnapshot(meta.actualModel);
}

export async function generateGroq(input, { env = process.env, signal, deadlineAt } = {}) {
  const start = performance.now();
  const meta = { provider: 'groq', configuredModel: null, actualModel: null,
    upstreamStatus: null, usage: emptyUsage(), estimatedCost: null, currency: 'USD' };
  const result = () => ({ ...meta, latencyMs: Math.round(performance.now() - start) });
  const fail = code => new ProviderError(code, result());
  const config = groqConfig.safeParse(env);
  if (!config.success) throw fail('PROVIDER_CONFIG_ERROR');
  const { GROQ_MODEL, GROQ_API_KEY } = config.data;
  meta.configuredModel = GROQ_MODEL;
  const request = chatRequest.safeParse(input);
  if (!request.success) throw fail('PROVIDER_INVALID_REQUEST');
  const body = await postJson({
    url: 'https://api.groq.com/openai/v1/chat/completions',
    headers: { Authorization: 'Bearer ' + GROQ_API_KEY },
    payload: { model: GROQ_MODEL, messages: request.data.messages, stream: false,
      max_completion_tokens: request.data.maxOutputTokens, reasoning_effort: 'low', include_reasoning: false },
    signal, deadlineAt, config: config.data, meta, fail, classify: groqHttpError,
  });
  accounting(body, meta);
  if (meta.upstreamStatus !== 200) throw fail(groqHttpError(meta.upstreamStatus, body?.error));
  const choices = body?.choices;
  if (!Array.isArray(choices) || choices.length !== 1) throw fail('PROVIDER_INVALID_RESPONSE');
  const choice = choices[0];
  const message = choice?.message;
  const finishReason = choice?.finish_reason;
  if (message?.refusal || finishReason === 'content_filter') throw fail('PROVIDER_SAFETY_BLOCKED');
  if (!['stop', 'length'].includes(finishReason) || message?.role !== 'assistant' ||
      typeof message.content !== 'string' || !message.content.trim() || message.tool_calls ||
      /<\/?think>|<\|channel\|>analysis/i.test(message.content)) throw fail('PROVIDER_INVALID_RESPONSE');
  return { ...result(), text: message.content, finishReason };
}
