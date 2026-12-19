import express from 'express';
import { requestId } from './middleware/request-id.js';
import { HttpError, handleError } from './middleware/errors.js';
import { checkDatabase } from './lib/prisma.js';
import { keysRouter } from './modules/keys/keys.routes.js';
import { requireAdmin } from './middleware/auth.js';
import { idSchema, listSchema, validate } from './modules/keys/keys.schema.js';
import { getUsage } from './modules/usage/usage.service.js';
import { mountChat } from './modules/chat/chat.routes.js';
import { limitsSchema } from './config/env.js';
import { createProtection } from './middleware/protection.js';

export function createApp({ db, logger, adminKey, geminiEnv, limits = {}, now }) {
  const app = express();
  const settings = limitsSchema.parse(limits);
  const protection = createProtection(settings, now);
  app.locals.protection = protection;
  app.disable('x-powered-by');
  app.disable('etag');
  app.use(requestId);
  app.use((req, res, next) => {
    res.locals.startedAt = new Date();
    const start = performance.now();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.once('finish', () => {
      const level = res.statusCode >= 500 ? 'error' : 'info';
      logger[level]({
        requestId: res.locals.requestId,
        method: req.method,
        route: req.route?.path ?? 'unmatched',
        status: res.statusCode,
        errorCode: res.locals.errorCode,
        latencyMs: Math.round(performance.now() - start),
      }, 'request completed');
    });
    next();
  });

  app.get('/health', async (req, res) => {
    try {
      await checkDatabase(db);
    } catch {
      throw new HttpError(503, 'DATABASE_UNAVAILABLE');
    }
    res.json({ status: 'ok', requestId: res.locals.requestId });
  });

  app.use('/admin/keys', requireAdmin(adminKey), keysRouter(db, settings.MAX_KEY_REQUEST_LIMIT));
  app.get('/admin/usage/:keyId', requireAdmin(adminKey), async (req, res) => {
    const data = await getUsage(db, validate(idSchema, req.params.keyId), validate(listSchema, req.query));
    res.json({ requestId: res.locals.requestId, data });
  });
  if (geminiEnv) mountChat(app, { db, logger, env: geminiEnv, protection });
  app.use((req, res, next) => next(new HttpError(404, 'NOT_FOUND')));
  app.use(handleError);
  return app;
}
