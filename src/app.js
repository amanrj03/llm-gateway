import express from 'express';
import { requestId } from './middleware/request-id.js';
import { HttpError, handleError } from './middleware/errors.js';
import { checkDatabase } from './lib/prisma.js';
import { keysRouter } from './modules/keys/keys.routes.js';
import { requireAdmin } from './middleware/auth.js';

export function createApp({ db, logger, adminKey }) {
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  app.use(requestId);
  app.use((req, res, next) => {
    const start = performance.now();
    res.setHeader('Cache-Control', 'no-store');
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

  app.use('/admin/keys', requireAdmin(adminKey), keysRouter(db));
  app.use((req, res, next) => next(new HttpError(404, 'NOT_FOUND')));
  app.use(handleError);
  return app;
}
