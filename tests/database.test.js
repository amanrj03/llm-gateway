import { readFileSync } from 'node:fs';
import { parseEnv as readVariables } from 'node:util';
import { randomUUID } from 'node:crypto';
import { afterAll, expect, test } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createDatabase } from '../src/lib/prisma.js';
import { createLogger } from '../src/lib/logger.js';

const env = parseEnv({ ...readVariables(readFileSync('.env.test', 'utf8')), NODE_ENV: 'test' });
const db = createDatabase(env.DATABASE_URL);
afterAll(() => db.$disconnect());

test('health reaches the dedicated PostgreSQL test database', async () => {
  const [row] = await db.$queryRaw`SELECT current_database() AS name`;
  expect(row.name).toBe('rentok_test');
  const app = createApp({ db, logger: createLogger('silent') });
  const res = await request(app).get('/health').expect(200);
  expect(res.body.status).toBe('ok');
});

test('all three migrated tables are readable', async () => {
  for (const table of [db.apiKey, db.usageLog, db.providerAttempt]) {
    expect(await table.count()).toBeGreaterThanOrEqual(0);
  }
});

test('PostgreSQL rejects consumption above the configured limit', async () => {
  const keyHash = randomUUID().replaceAll('-', '').repeat(2);
  await expect(db.apiKey.create({ data: {
    name: 'constraint test', keyHash, keyPrefix: 'test', requestLimit: 1, usedRequests: 2,
  } })).rejects.toThrow(/ApiKey_budget|constraint/i);
  expect(await db.apiKey.count({ where: { keyHash } })).toBe(0);
});
