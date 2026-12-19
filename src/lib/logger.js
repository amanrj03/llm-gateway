import pino from 'pino';

const sensitive = [
  'authorization', 'cookie', 'headers', 'body', 'messages', 'prompt',
  'password', 'apiKey', 'keyHash', 'adminSecret', 'providerKey', 'token',
  'DATABASE_URL', 'ADMIN_SECRET', 'ADMIN_API_KEY', 'adminKey', 'GEMINI_API_KEY', 'GROQ_API_KEY',
];

export function createLogger(level, destination) {
  return pino({
    level,
    base: undefined,
    redact: {
      paths: sensitive.flatMap(field => [field, '*.' + field, '*.*.' + field]),
      censor: '[REDACTED]',
    },
  }, destination);
}
