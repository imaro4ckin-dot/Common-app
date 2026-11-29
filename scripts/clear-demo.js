import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb } from '../src/db.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENV_PATH = resolve(__dirname, '../.env');

if (typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile(ENV_PATH);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
}

const db = await createDb(process.env.DATABASE_URL, { seed: false });
try {
  const removed = await db.query('DELETE FROM public.users WHERE auth0_sub IS NULL');
  const remaining = await db.one(
    `SELECT
       (SELECT count(*)::int FROM public.users) AS users,
       (SELECT count(*)::int FROM public.groups) AS groups,
       (SELECT count(*)::int FROM public.messages) AS messages`
  );
  console.log(
    `Removed ${removed.rowCount} demo user(s) and their cascaded demo groups. Remaining: ${remaining.users} real user(s), ${remaining.groups} group(s), ${remaining.messages} message(s).`
  );
} finally {
  await db.close();
}
