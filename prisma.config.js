import { existsSync, readFileSync } from 'node:fs';
import { parseEnv as readVariables } from 'node:util';
import { defineConfig } from 'prisma/config';
import { parseEnv } from './src/config/env.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const test = process.env.npm_lifecycle_event === 'db:migrate:test';
const { DATABASE_URL } = parseEnv(test
  ? { ...readVariables(readFileSync('.env.test', 'utf8')), NODE_ENV: 'test' }
  : process.env);
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: DATABASE_URL },
});
