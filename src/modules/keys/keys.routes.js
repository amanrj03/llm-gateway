import { Router, json } from 'express';
import { HttpError } from '../../middleware/errors.js';
import { createSchema, updateSchema, idSchema, listSchema, validate } from './keys.schema.js';
import { createKey, listKeys, updateKey } from './keys.service.js';

const parse = json({ limit: '32kb', inflate: false });
function body(req, res, next) {
  parse(req, res, error => {
    if (!error) return next();
    if (error.status === 413) return next(new HttpError(413, 'PAYLOAD_TOO_LARGE'));
    next(new HttpError(400, 'INVALID_REQUEST'));
  });
}

export function keysRouter(db) {
  const router = Router();
  router.post('/', body, async (req, res) => {
    const data = await createKey(db, validate(createSchema, req.body));
    res.status(201).json({ requestId: res.locals.requestId, data });
  });
  router.get('/', async (req, res) => {
    const page = await listKeys(db, validate(listSchema, req.query));
    res.json({ requestId: res.locals.requestId, ...page });
  });
  router.patch('/:id', body, async (req, res) => {
    const id = validate(idSchema, req.params.id);
    const data = await updateKey(db, id, validate(updateSchema, req.body));
    res.json({ requestId: res.locals.requestId, data });
  });
  return router;
}
