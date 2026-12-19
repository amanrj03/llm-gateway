import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

export function createDatabase(connectionString) {
  const adapter = new PrismaPg({
    connectionString,
    connectionTimeoutMillis: 2000,
    statement_timeout: 2000,
    query_timeout: 2500,
    max: 10,
  });
  return new PrismaClient({ adapter });
}

export async function checkDatabase(db) {
  let timer;
  try {
    await Promise.race([
      db.$queryRaw`SELECT 1`,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Readiness timeout')), 3000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
