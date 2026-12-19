import { geminiConfig } from '../config/env.js';
import { pricingSnapshot } from '../config/pricing.js';
import { estimateCost } from '../lib/token-cost.js';
import { chatRequest, emptyUsage } from './provider-contract.js';
import { ProviderError, geminiHttpError } from './provider-errors.js';

const blocked = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT',
  'SPII', 'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT', 'IMAGE_RECITATION', 'MODEL_ARMOR']);

function requestBody({ messages, maxOutputTokens }) {
  const system = messages[0].role === 'system' ? messages[0] : null;
  return {
    systemInstruction: system ? { parts: [{ text: system.content }] } : undefined,
    contents: messages.slice(system ? 1 : 0).map(({ role, content }) => ({
      role: role === 'assistant' ? 'model' : 'user', parts: [{ text: content }],
    })),
    generationConfig: { maxOutputTokens, candidateCount: 1 },
  };
}

function accounting(body, meta) {
  const model = body?.modelVersion;
  if (typeof model === 'string' && /^gemini-[a-z0-9.-]{1,94}$/.test(model)) meta.actualModel = model;
  const raw = body?.usageMetadata;
  if (!raw) return;
  const counts = {
    inputTokens: raw.promptTokenCount, outputTokens: raw.candidatesTokenCount,
    thinkingTokens: raw.thoughtsTokenCount, cachedInputTokens: raw.cachedContentTokenCount,
    totalTokens: raw.totalTokenCount,
  };
  let valid = !raw.toolUsePromptTokenCount;
  for (const [field, count] of Object.entries(counts)) {
    if (count === undefined) continue;
    if (Number.isInteger(count) && count >= 0 && count <= 2147483647) meta.usage[field] = count;
    else valid = false;
  }
  if (valid) meta.estimatedCost = estimateCost(meta.actualModel, meta.usage);
  if (meta.estimatedCost !== null) meta.pricingSnapshot = pricingSnapshot(meta.actualModel);
}

function completion(body, fail) {
  const candidates = body?.candidates;
  const denied = ratings => Array.isArray(ratings) && ratings.some(rating => rating?.blocked === true);
  if (body?.promptFeedback?.blockReason || denied(body?.promptFeedback?.safetyRatings) ||
      (Array.isArray(candidates) && candidates.some(c => blocked.has(c?.finishReason) || denied(c?.safetyRatings)))) {
    throw fail('PROVIDER_SAFETY_BLOCKED');
  }
  if (!Array.isArray(candidates) || candidates.length !== 1) throw fail('PROVIDER_INVALID_RESPONSE');
  const candidate = candidates[0];
  const parts = candidate?.content?.parts;
  const reason = candidate?.finishReason;
  if (!['STOP', 'MAX_TOKENS'].includes(reason) || !Array.isArray(parts)) {
    throw fail('PROVIDER_INVALID_RESPONSE');
  }
  let text = '';
  for (const part of parts) {
    if (part?.thought === true) continue;
    if (typeof part?.text !== 'string' || (part.thought !== undefined && part.thought !== false)) {
      throw fail('PROVIDER_INVALID_RESPONSE');
    }
    text += part.text;
  }
  if (!text.trim()) throw fail('PROVIDER_INVALID_RESPONSE');
  return { text, finishReason: reason === 'STOP' ? 'stop' : 'length' };
}

/** deadlineAt is an optional absolute Unix time in ms shared across attempts. */
export async function generateGemini(input, { env = process.env, signal, deadlineAt } = {}) {
  const start = performance.now();
  const meta = { provider: 'gemini', configuredModel: null, actualModel: null,
    upstreamStatus: null, usage: emptyUsage(), estimatedCost: null, currency: 'USD' };
  const result = () => ({ ...meta, latencyMs: Math.round(performance.now() - start) });
  const fail = code => new ProviderError(code, result());
  const config = geminiConfig.safeParse(env);
  if (!config.success) throw fail('PROVIDER_CONFIG_ERROR');
  const { GEMINI_MODEL, GEMINI_API_KEY, PROVIDER_TIMEOUT_MS, REQUEST_DEADLINE_MS } = config.data;
  meta.configuredModel = GEMINI_MODEL;
  const request = chatRequest.safeParse(input);
  if (!request.success) throw fail('PROVIDER_INVALID_REQUEST');
  if (signal?.aborted) throw fail('PROVIDER_CANCELLED');
  const remaining = Math.min(REQUEST_DEADLINE_MS, deadlineAt === undefined ? Infinity : deadlineAt - Date.now());
  const timeout = Math.min(PROVIDER_TIMEOUT_MS, remaining);
  if (!(timeout > 0)) throw fail('PROVIDER_DEADLINE_EXCEEDED');

  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + GEMINI_MODEL + ':generateContent';
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: combined,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
      body: JSON.stringify(requestBody(request.data)),
    });
    meta.upstreamStatus = response.status;
    const body = await response.json().catch(error => {
      if (error instanceof SyntaxError) return null;
      throw error;
    });
    combined.throwIfAborted();
    if (!response.ok) throw fail(geminiHttpError(response.status, body?.error));
    accounting(body, meta);
    const answer = completion(body, fail);
    return { ...result(), ...answer };
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (signal?.aborted) throw fail('PROVIDER_CANCELLED');
    // A failed error-body read must not turn a known 4xx into a retryable timeout.
    if (meta.upstreamStatus >= 400) throw fail(geminiHttpError(meta.upstreamStatus));
    if (controller.signal.aborted) {
      throw fail(remaining <= PROVIDER_TIMEOUT_MS ? 'PROVIDER_DEADLINE_EXCEEDED' : 'PROVIDER_TIMEOUT');
    }
    throw fail('PROVIDER_NETWORK_ERROR');
  } finally {
    clearTimeout(timer);
  }
}
