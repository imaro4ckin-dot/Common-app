import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Starts Common for browser E2E tests (Playwright `webServer`).
 * - DATABASE_URL set (CI Postgres service / Docker): real PostgreSQL.
 * - Otherwise: embedded in-process PostgreSQL 17 (PGlite) seeded with demo data.
 * Auth0 stays unconfigured at /api/auth/config so `e2e/public.spec.js` exercises the signed-out
 * flow, while `e2e/authenticated.spec.js` mocks `cdn.auth0.com` in the browser and presents
 * deterministic `e2e-*` test tokens verified only by this local harness.
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT) || 3457;

const { AuthError } = await import(`${ROOT}/src/auth.js`);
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

const seededUsers = await db.all('SELECT id, name, verified FROM public.users');
const seededTokens = Object.create(null);
for (const u of seededUsers) {
  const sub = `auth0|e2e-${u.id}`;
  await db.query('UPDATE public.users SET auth0_sub = $1 WHERE id = $2', [sub, u.id]);
  seededTokens[`e2e-tok-${u.id}`] = {
    sub,
    name: u.name,
    email: `${u.id}@example.com`,
    emailVerified: Boolean(u.verified)
  };
}

async function verifyAccessToken(token) {
  if (seededTokens[token]) {
    return seededTokens[token];
  }
  if (/^e2e-new-([a-z0-9_-]{3,40})$/i.test(token)) {
    return {
      sub: `auth0|${token}`,
      name: 'E2E Newcomer',
      email: `${token}@example.com`,
      emailVerified: true
    };
  }
  throw new AuthError('Invalid or expired access token', 401, 'invalid_token');
}

const app = createApp(db, {
  authConfig: { configured: false, domain: '', clientId: '', audience: '' },
  allowDemoReset: false,
  rateLimit: false,
  verifyAccessToken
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
