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

  // No tools. Only infer zero unreported reasoning when totals reconcile.
  if (thoughts == null && total !== input + output) return null;
  const generated = output + (thoughts ?? 0);
  if (total != null && total !== input + generated) return null;
  // Google's implicit caching examples treat an omitted hit count as no hit.
  const cached = cachedInputTokens ?? 0;
  if (cached > input) return null;
  const nanos = BigInt(input - cached) * rates.input + BigInt(cached) * rates.cached +
    BigInt(generated) * rates.output;
  return String(nanos / 1000000000n) + '.' + String(nanos % 1000000000n).padStart(9, '0') + '0';
}
