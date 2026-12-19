import { textRates } from '../config/pricing.js';

// A millidollar per million tokens is one nanodollar per token.
// Return an exact DECIMAL(20,10) string without binary floating point.
export function estimateCost(model, usage) {
  if (!Object.hasOwn(textRates, model) || !usage) return null;
  const rates = textRates[model];
  const { inputTokens: input, outputTokens: output, thinkingTokens: thoughts,
    cachedInputTokens, totalTokens: total } = usage;
  const counts = [input, output, thoughts, cachedInputTokens, total];
  if (counts.some(n => n != null && (!Number.isInteger(n) || n < 0 || n > 2147483647))) return null;
  if (input == null || output == null) return null;

  // Groq reports reasoning inside completion_tokens. Gemini reports it separately.
  const included = model.startsWith('openai/');
  if (included && thoughts > output) return null;
  if (!included && thoughts == null && total !== input + output) return null;
  const generated = included ? output : output + (thoughts ?? 0);
  if (total != null && total !== input + generated) return null;
  // No reported cache hit means no discount in this list-price estimate.
  const cached = cachedInputTokens ?? 0;
  if (cached > input) return null;
  const nanos = BigInt(input - cached) * rates.input + BigInt(cached) * rates.cached +
    BigInt(generated) * rates.output;
  return String(nanos / 1000000000n) + '.' + String(nanos % 1000000000n).padStart(9, '0') + '0';
}
