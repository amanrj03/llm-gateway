import { z } from 'zod';

const milliseconds = z.coerce.number().int().positive().max(120000);
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  PROVIDER_TIMEOUT_MS: milliseconds.default(8000),
  REQUEST_DEADLINE_MS: milliseconds.default(20000),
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
  if (!url.hostname || url.pathname.length < 2 ||
      (config.NODE_ENV !== 'production' && (url.pathname !== expected || url.search))) {
    throw new Error('Invalid DATABASE_URL for selected environment');
  }
  return config;
}
