import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const action = process.argv[2];
const data = 'tmp/pgdata';
if (process.env.NODE_ENV === 'production' ||
    readFileSync(data + '/PG_VERSION', 'utf8').trim() !== '18' ||
    !['start', 'stop', 'status'].includes(action)) {
  throw new Error('Expected the existing local PostgreSQL 18 cluster');
}
const args = [action, '-D', data];
if (action === 'start') args.push('-l', 'tmp/postgres.log', '-o', '-h 127.0.0.1 -p 55432', '-w');
if (action === 'stop') args.push('-m', 'fast', '-w');
const result = spawnSync('C:/Program Files/PostgreSQL/18/bin/pg_ctl.exe', args, { stdio: 'inherit' });
process.exitCode = result.status ?? 1;
