import { digest, generateKey } from '../../lib/keys.js';
import { HttpError } from '../../middleware/errors.js';

const select = {
  id: true, name: true, keyPrefix: true, requestLimit: true, usedRequests: true,
  isActive: true, createdAt: true, updatedAt: true,
};

function metadata(row) {
  return { ...row, remainingRequests: row.requestLimit - row.usedRequests };
}

async function query(operation) {
  try {
    return await operation;
  } catch (error) {
    if (error.code === 'P2002') throw new HttpError(500, 'INTERNAL_ERROR');
    throw new HttpError(503, 'DATABASE_UNAVAILABLE');
  }
}

export async function createKey(db, { name, requestLimit }) {
  const apiKey = generateKey();
  const row = await query(db.apiKey.create({
    data: { name, requestLimit, keyHash: digest(apiKey), keyPrefix: apiKey.slice(0, 11) },
    select,
  }));
  return { ...metadata(row), apiKey };
}

export async function listKeys(db, { limit, after }) {
  const rows = await query(db.apiKey.findMany({
    where: after ? { id: { gt: after } } : {},
    select, orderBy: { id: 'asc' }, take: limit + 1,
  }));
  const data = rows.slice(0, limit).map(metadata);
  return { data, nextCursor: rows.length > limit ? data.at(-1).id : null };
}

export async function updateKey(db, id, changes) {
  // One guarded UPDATE ... RETURNING. The subsequent read only classifies a miss.
  const where = { id };
  if (changes.requestLimit !== undefined) where.usedRequests = { lte: changes.requestLimit };
  const [row] = await query(db.apiKey.updateManyAndReturn({ where, data: changes, select }));
  if (row) return metadata(row);
  const exists = await query(db.apiKey.findUnique({ where: { id }, select: { id: true } }));
  if (!exists) throw new HttpError(404, 'KEY_NOT_FOUND');
  throw new HttpError(409, 'BUDGET_LIMIT_BELOW_USAGE');
}
