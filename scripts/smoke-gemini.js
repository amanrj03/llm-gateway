import { generateGemini } from '../src/providers/gemini.js';
import { ProviderError } from '../src/providers/provider-errors.js';

try {
  const result = await generateGemini({
    messages: [{ role: 'user', content: 'Reply with only the word Hello.' }],
    maxOutputTokens: 64,
  });
  // Explicit private CLI preview only. Application logging never receives text.
  const { configuredModel, actualModel, usage, estimatedCost, currency, latencyMs, finishReason } = result;
  const preview = result.text.replaceAll(process.env.GEMINI_API_KEY, '[redacted]').slice(0, 80);
  console.log(JSON.stringify({ configuredModel, actualModel, preview, finishReason,
    usage, estimatedCost, currency, latencyMs }, null, 2));
} catch (error) {
  if (error instanceof ProviderError) {
    console.error(error.code, error.upstreamStatus ?? '', error.latencyMs + 'ms');
    if (error.code === 'PROVIDER_CONFIG_ERROR') {
      console.error('Check GEMINI_API_KEY, GEMINI_MODEL, timeout settings and project eligibility.');
    }
  } else console.error('Gemini smoke test failed');
  process.exitCode = 1;
}
