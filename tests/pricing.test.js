import { expect, test } from 'vitest';
import { estimateCost } from '../src/lib/token-cost.js';

const model = 'gemini-3.1-flash-lite';
const base = { inputTokens: 1000, outputTokens: 100, thinkingTokens: 0 };
const cost = changes => estimateCost(model, { ...base, ...changes });

test('standard text prices and zero counts', () => {
  expect(cost({})).toBe('0.0004000000');
  expect(cost({ inputTokens: 0, outputTokens: 0 })).toBe('0.0000000000');
});

test('cached input replaces regular input and thoughts add to candidate output once', () => {
  expect(cost({ cachedInputTokens: 200, thinkingTokens: 50, totalTokens: 1150 })).toBe('0.0004300000');
  expect(cost({ inputTokens: 1, cachedInputTokens: 1, outputTokens: 0 })).toBe('0.0000000250');
});

test('missing counts and unpriced models stay unknown', () => {
  expect(estimateCost('gemini-unpriced', base)).toBeNull();
  expect(estimateCost(model, null)).toBeNull();
  for (const field of Object.keys(base)) expect(cost({ [field]: null })).toBeNull();
  expect(cost({ thinkingTokens: null, totalTokens: 1100 })).toBe('0.0004000000');
});

test('contradictory and invalid counts never produce estimates', () => {
  for (const changes of [{ totalTokens: 1001 }, { cachedInputTokens: 1001 }, { outputTokens: -1 },
    { inputTokens: 1.5 }, { thinkingTokens: '1' }]) expect(cost(changes)).toBeNull();
});
