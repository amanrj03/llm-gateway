import { randomBytes } from 'node:crypto';
import { writeFileSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const file = '.env';
const source = readFileSync(file, 'utf8');
const config = parseEnv(source);
if (config.NODE_ENV === 'production' || process.env.NODE_ENV === 'production') {
  throw new Error('Local development only');
}
if (config.ADMIN_API_KEY && config.ADMIN_API_KEY !== 'REPLACE_WITH_GENERATED_SECRET') {
  throw new Error('ADMIN_API_KEY already configured. Refusing to replace it.');
}
const entry = 'ADMIN_API_KEY=adm_' + randomBytes(32).toString('hex');
const updated = source.replace(/^ADMIN_API_KEY=REPLACE_WITH_GENERATED_SECRET$/m, entry);
writeFileSync(file, updated === source ? source + '\n' + entry + '\n' : updated);
console.log('Local admin credential saved to .env');
