import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Starts Common for browser E2E tests (Playwright `webServer`).
 * - DATABASE_URL set (CI Postgres service / Docker): real PostgreSQL.
 * - Otherwise: embedded in-process PostgreSQL 17 (PGlite) seeded with demo data.
 * Auth0 is intentionally left unconfigured so E2E exercises the public signed-out experience
 * without ever touching real credentials.
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT) || 3457;

const { createDb, initDb, wrapClient } = await import(`${ROOT}/src/db.js`);
const { createApp } = await import(`${ROOT}/src/server.js`);

let db;
if (process.env.DATABASE_URL) {
  db = await createDb(process.env.DATABASE_URL, { seed: true });
} else {
  const { PGlite } = await import('@electric-sql/pglite');
  db = wrapClient(new PGlite());
  await initDb(db, { seed: true });
}

const app = createApp(db, {
  authConfig: { configured: false, domain: '', clientId: '', audience: '' },
  allowDemoReset: false,
  rateLimit: false
});
const server = createServer(app);

async function shutdown() {
  app.closeSse();
  server.close();
  await db.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(port, '127.0.0.1', () => {
  console.log(`Common E2E server ready at http://127.0.0.1:${port}`);
});
