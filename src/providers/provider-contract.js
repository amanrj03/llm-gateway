import { z } from 'zod';

const message = z.strictObject({
  role: z.enum(['system', 'user', 'assistant']),
  content: z.string().min(1).max(4000).refine(text => text.trim().length > 0),
});

export const chatRequest = z.strictObject({
  messages: z.array(message).min(1).max(16).refine(messages => {
    const turns = messages[0]?.role === 'system' ? messages.slice(1) : messages;
    return turns.length % 2 === 1 &&
      turns.every(({ role }, i) => role === (i % 2 ? 'assistant' : 'user'));
  }),
  maxOutputTokens: z.number().int().min(1).max(1024).default(256),
});

/** Counts are nullable. Groq completion counts include reasoning, Gemini candidates exclude it. */
export function emptyUsage() {
  return {
    inputTokens: null, outputTokens: null, thinkingTokens: null,
    cachedInputTokens: null, totalTokens: null,
  };
}
