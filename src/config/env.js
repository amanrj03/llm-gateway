import { z } from 'zod';

const milliseconds = z.coerce.number().int().positive().max(120000);
const timeouts = {
  PROVIDER_TIMEOUT_MS: milliseconds.default(8000),
  REQUEST_DEADLINE_MS: milliseconds.default(20000),
};
export const geminiConfig = z.object({
  // Provider credentials are opaque. Accept visible ASCII, never whitespace or control bytes.
  GEMINI_API_KEY: z.string().regex(/^[!-~]{16,1024}$/).refine(key => key !== 'REPLACE_WITH_GEMINI_KEY'),
  GEMINI_MODEL: z.string().regex(/^gemini-[a-z0-9][a-z0-9.-]{0,93}$/).default('gemini-3.1-flash-lite'),
  ...timeouts,
});
export const groqConfig = z.object({
  GROQ_API_KEY: z.string().regex(/^[!-~]{16,1024}$/).refine(key => key !== 'REPLACE_WITH_GROQ_KEY'),
  GROQ_MODEL: z.enum(['openai/gpt-oss-20b', 'openai/gpt-oss-120b']).default('openai/gpt-oss-20b'),
  ...timeouts,
});

export function parseFallback(input) {
  const enabled = input.FALLBACK_ENABLED ?? 'false';
  if (enabled === 'false') return { FALLBACK_ENABLED: 'false' };
  if (enabled !== 'true') throw new Error('FALLBACK_ENABLED must be true or false');
  const parsed = groqConfig.safeParse(input);
  if (!parsed.success) throw new Error('Invalid fallback configuration for ' +
    parsed.error.issues.map(issue => issue.path[0]).join(', '));
  return { FALLBACK_ENABLED: 'true', ...parsed.data };
}

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  ...timeouts,
});

export function parseEnv(input) {
  const result = schema.safeParse(input);
  if (!result.success) {
    const names = result.error.issues.map(issue => issue.path.join('.'));
    throw new Error('Invalid configuration for ' + names.join(', '));
  }
  const config = result.data;
  const url = new URL(config.DATABASE_URL);
  const expected = config.NODE_ENV === 'test' ? '/rentok_test' : '/rentok_dev';
  if (config.NODE_ENV === 'test' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('Test database must be local');
  }
  if (!url.hostname || url.pathname.length < 2 ||
      (config.NODE_ENV !== 'production' && (url.pathname !== expected || url.search))) {
    throw new Error('Invalid DATABASE_URL for selected environment');
  }
  return config;
}

// Database tooling does not require access to an administrative API credential.
export function parseServerEnv(input) {
  const config = parseEnv(input);
  const admin = z.string().regex(/^adm_[a-f0-9]{64}$/)
    .refine(value => new Set(value.slice(4)).size >= 8)
    .safeParse(input.ADMIN_API_KEY);
  if (!admin.success) throw new Error('Invalid configuration for ADMIN_API_KEY');
  return { ...config, ADMIN_API_KEY: admin.data, ...parseFallback(input) };
}
