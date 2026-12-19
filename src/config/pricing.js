// Standard text, USD per million tokens in thousandths of a dollar.
// Verified 2026-12-19 https://aistudio.google.com/docs/pricing#gemini-3.1-flash-lite
export const textRates = {
  'gemini-3.1-flash-lite': { input: 250n, cached: 25n, output: 1500n },
  // Groq model cards, verified 2026-12-19. Use the listed cached price.
  'openai/gpt-oss-20b': { input: 170n, cached: 90n, output: 360n },
  'openai/gpt-oss-120b': { input: 330n, cached: 170n, output: 710n },
};

export function pricingSnapshot(model) {
  if (!Object.hasOwn(textRates, model)) return null;
  const rates = textRates[model];
  const groq = model.startsWith('openai/');
  const usd = n => String(n / 1000n) + '.' + String(n % 1000n).padStart(3, '0');
  return {
    provider: groq ? 'groq' : 'gemini', model, currency: 'USD', tier: 'standard-text',
    perMillion: { input: usd(rates.input), cachedInput: usd(rates.cached), output: usd(rates.output) },
    thinking: groq ? 'reasoning is a subset of completion tokens' :
      'added to candidate output once; assume none only if totals reconcile',
    cache: 'subset of input; missing hits priced as regular input',
    source: groq ? 'https://console.groq.com/docs/model/' + model :
      'https://aistudio.google.com/docs/pricing#' + model, verified: '2026-12-19',
  };
}
