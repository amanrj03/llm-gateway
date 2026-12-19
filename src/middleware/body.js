import { json } from 'express';
import { HttpError } from './errors.js';

const parse = json({ limit: '32kb', inflate: false });
export function body(req, res, next) {
  parse(req, res, error => {
    if (!error) return next();
    if (error.status === 413) return next(new HttpError(413, 'PAYLOAD_TOO_LARGE'));
    next(new HttpError(400, 'INVALID_REQUEST'));
  });
}
