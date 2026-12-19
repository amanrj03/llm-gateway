import { createHash, randomBytes } from 'node:crypto';

export function generateKey() {
  return 'vg_' + randomBytes(32).toString('base64url');
}

export function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}
