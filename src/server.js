import { createApp } from './app.js';
import { parseServerEnv } from './config/env.js';
import { createLogger } from './lib/logger.js';
import { createDatabase } from './lib/prisma.js';

function start(config) {
  const logger = createLogger(config.LOG_LEVEL);
  const db = createDatabase(config.DATABASE_URL);
  const app = createApp({
    db, logger, adminKey: config.ADMIN_API_KEY, limits: config,
    geminiEnv: {
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      GEMINI_MODEL: process.env.GEMINI_MODEL,
      FALLBACK_ENABLED: config.FALLBACK_ENABLED,
      GROQ_MODEL: config.GROQ_MODEL,
      GROQ_API_KEY: config.GROQ_API_KEY,
      PROVIDER_TIMEOUT_MS: config.PROVIDER_TIMEOUT_MS,
      REQUEST_DEADLINE_MS: config.REQUEST_DEADLINE_MS,
    },
  });
  const host = config.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1';
  const server = app.listen(config.PORT, host, () => {
    logger.info({ port: config.PORT }, 'listening');
  });

  let closing = false;
  function shutdown() {
    if (closing) return;
    closing = true;
    const deadline = setTimeout(() => process.exit(1), 10000);
    deadline.unref();
    server.close(async () => {
      try {
        await db.$disconnect();
        logger.info('shutdown complete');
      } catch {
        logger.error('database shutdown failed');
        process.exitCode = 1;
      }
    });
  }

  server.on('error', () => {
    logger.error('HTTP listener failed');
    process.exitCode = 1;
    shutdown();
  });
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

let config;
try {
  config = parseServerEnv(process.env);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
if (config) {
  try {
    start(config);
  } catch {
    console.error('Gateway initialization failed');
    process.exitCode = 1;
  }
}
