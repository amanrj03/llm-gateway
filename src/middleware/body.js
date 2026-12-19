import { json } from 'express';
import { HttpError } from './errors.js';

const parse = json({ limit: '32kb', inflate: false });
export function body(req, res, next) {
  if (req.is('application/json') === false) return next(new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE'));
  parse(req, res, error => {
    if (!error) return next();
    if (error.status === 413) return next(new HttpError(413, 'PAYLOAD_TOO_LARGE'));
    if (error.status === 415) return next(new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE'));
    next(new HttpError(400, 'INVALID_REQUEST'));
  });
}
