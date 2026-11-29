import { EventEmitter } from 'node:events';

import { AuthError } from '../src/auth.js';
import { createDb, initDb, wrapClient } from '../src/db.js';

/**
 * Create a clean PostgreSQL database for a single test.
 * - When `TEST_DATABASE_URL` is set (e.g. GitHub Actions Postgres 17 service or local Docker),
 *   connects via `pg.Pool` and resets the `public` schema cleanly.
 * - Otherwise, spins up an isolated in-memory PostgreSQL 17 instance via `@electric-sql/pglite`.
 */
export async function createTestDb({ seed = true } = {}) {
  const testUrl = process.env.TEST_DATABASE_URL;
  if (testUrl) {
    const db = await createDb({ connectionString: testUrl, seed: false, skipInit: true });
    await db.exec('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
    await initDb(db, { seed });
    return db;
  }

  const { PGlite } = await import('@electric-sql/pglite');
  const db = wrapClient(new PGlite());
  await initDb(db, { seed });
  return db;
}

export async function linkSeededUsers(db, prefix = 'seed') {
  const rows = await db.all('SELECT id, name, verified FROM public.users');
  const tokens = {};
  for (const r of rows) {
    const sub = `auth0|${prefix}-${r.id}`;
    await db.query('UPDATE public.users SET auth0_sub = $1 WHERE id = $2', [sub, r.id]);
    tokens[`tok-${r.id}`] = {
      sub,
      name: r.name,
      email: `${r.id}@example.com`,
      emailVerified: Boolean(r.verified)
    };
  }
  return tokens;
}

export function createTestVerifier(tokenMap) {
  return async function verifyAccessToken(token) {
    const claims = tokenMap[token];
    if (!claims) throw new AuthError('Invalid or expired access token', 401, 'invalid_token');
    return claims;
  };
}

export function createMockReq({ method = 'GET', url = '/', headers = {}, body = null }) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host: 'localhost', ...headers };

  req[Symbol.asyncIterator] = async function* () {
    if (body !== null && body !== undefined) {
      const str = typeof body === 'string' ? body : JSON.stringify(body);
      yield Buffer.from(str, 'utf8');
    }
  };
  return req;
}

export function invokeApp(app, { method = 'GET', url = '/', headers = {}, body = null, token = null } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers
    };
    const req = createMockReq({ method, url, headers: reqHeaders, body });
    const chunks = [];
    let statusCode = 200;
    let resHeaders = {};
    const res = {
      writeHead(code, hdrs = {}) {
        statusCode = code;
        resHeaders = { ...resHeaders, ...hdrs };
      },
      write(chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
      },
      end(chunk) {
        if (chunk) this.write(chunk);
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        if ((resHeaders['Content-Type'] || '').includes('application/json')) {
          try { json = JSON.parse(text); } catch {}
        }
        resolve({ status: statusCode, headers: resHeaders, text, data: json });
      }
    };
    Promise.resolve(app(req, res)).catch(reject);
  });
}
