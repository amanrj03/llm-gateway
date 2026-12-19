import { randomUUID } from 'node:crypto';

export function requestId(req, res, next) {
  res.locals.requestId = randomUUID();
  res.setHeader('X-Request-Id', res.locals.requestId);
  next();
}
