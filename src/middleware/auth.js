import { timingSafeEqual } from 'node:crypto';
import { digest } from '../lib/keys.js';
import { HttpError } from './errors.js';

function bearer(req) {
  if (req.headersDistinct.authorization?.length !== 1) return;
  return /^Bearer ([A-Za-z0-9_-]+)$/i.exec(req.headers.authorization)?.[1];
}

export function requireAdmin(secret) {
  const expected = secret && Buffer.from(digest(secret), 'hex');
  return (req, res, next) => {
    const token = bearer(req);
    // Both buffers are SHA-256 digests, independent of credential length.
    if (!expected || !token?.startsWith('adm_') ||
        !timingSafeEqual(expected, Buffer.from(digest(token), 'hex'))) {
      throw new HttpError(401, 'INVALID_ADMIN_CREDENTIAL');
    }
    next();
  };
}

export function requireVirtualKey(db) {
  return async (req, res, next) => {
    const token = bearer(req);
    const invalid = new HttpError(401, 'INVALID_API_KEY');
    if (!/^vg_[A-Za-z0-9_-]{43}$/.test(token)) throw invalid;
    let key;
    try {
      key = await db.apiKey.findUnique({
        where: { keyHash: digest(token) },
        select: { id: true, isActive: true },
      });
    } catch {
      throw new HttpError(503, 'DATABASE_UNAVAILABLE');
    }
    if (!key?.isActive) throw invalid;
    // Admission must independently recheck active status in its conditional write.
    res.locals.apiKeyId = key.id;
    next();
  };
}
