import test from 'node:test';
import assert from 'node:assert/strict';

import { createApp } from '../src/server.js';
import { createTestDb, createTestVerifier, invokeApp, linkSeededUsers } from './helpers.js';

async function makeApp() {
  const db = await createTestDb();
  const tokens = await linkSeededUsers(db, 'sec');
  const app = createApp(db, {
    allowDemoReset: false,
    verifyAccessToken: createTestVerifier(tokens)
  });
  return { db, app };
}

test('security: health endpoints, path traversal, malformed JSON, payload size limit, unknown API, and disabled demo reset', async () => {
  const { db, app } = await makeApp();
  try {
    // Health endpoints verify live PostgreSQL connectivity
    const hz = await invokeApp(app, { url: '/healthz' });
    assert.equal(hz.status, 200);
    assert.equal(hz.data.ok, true);
    assert.equal(hz.data.db, 'postgres');

    const apiHealth = await invokeApp(app, { url: '/api/health' });
    assert.equal(apiHealth.status, 200);
    assert.equal(apiHealth.data.ok, true);

    // Path traversal attempts never read files outside public/
    for (const badPath of ['/../package.json', '/%2e%2e/package.json', '/../../etc/passwd', '/../.env']) {
      const r = await invokeApp(app, { url: badPath });
      assert.equal(r.text.includes('"scripts"'), false, `Leaked package.json on ${badPath}`);
      assert.equal(r.text.includes('AUTH0_DOMAIN'), false, `Leaked .env on ${badPath}`);
      assert.ok([200, 403].includes(r.status));
    }

    // Malformed JSON returns 400
    const badJson = await invokeApp(app, {
      method: 'PATCH',
      url: '/api/me',
      token: 'tok-me',
      body: '{invalid json'
    });
    assert.equal(badJson.status, 400);

    // Oversized body > 1MB returns 413
    const huge = await invokeApp(app, {
      method: 'PATCH',
      url: '/api/me',
      token: 'tok-me',
      body: JSON.stringify({ intro: 'a'.repeat(1024 * 1024 + 64) })
    });
    assert.equal(huge.status, 413);

    // Unknown API route returns 404
    const notFound = await invokeApp(app, { url: '/api/does-not-exist', token: 'tok-me' });
    assert.equal(notFound.status, 404);

    // Demo reset is forbidden when ALLOW_DEMO_RESET !== 'true'
    const resetRes = await invokeApp(app, { method: 'POST', url: '/api/reset', token: 'tok-me' });
    assert.equal(resetRes.status, 403);
  } finally {
    app.closeSse();
    await db.close();
  }
});

test('security: Open Graph /g/:id escapes HTML in group names and descriptions', async () => {
  const { db, app } = await makeApp();
  try {
    const createRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/groups',
      token: 'tok-me',
      body: {
        name: 'Coffee </title><script>alert(1)</script>',
        cat: 'coffee',
        date: '2026-12-10',
        time: '18:00',
        place: 'Main Square',
        desc: '"><img src=x onerror=alert(1)>'
      }
    });
    assert.equal(createRes.status, 201);
    const ogRes = await invokeApp(app, { url: `/g/${createRes.data.id}` });
    assert.equal(ogRes.status, 200);
    assert.equal(ogRes.text.includes('<script>alert(1)</script>'), false);
    assert.match(ogRes.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  } finally {
    app.closeSse();
    await db.close();
  }
});

test('security: authorization boundaries for non-members, non-hosts, self-actions, and bi-directional blocks', async () => {
  const { db, app } = await makeApp();
  try {
    // Non-member ('marta') blocked from member-only actions on 'run'
    for (const req of [
      { method: 'POST', url: '/api/groups/run/rsvp', body: { status: 'going' } },
      { method: 'POST', url: '/api/groups/run/arrive', body: {} },
      { method: 'POST', url: '/api/groups/run/welcome-buddy' },
      { method: 'POST', url: '/api/groups/run/messages', body: { text: 'Intruder' } },
      { method: 'POST', url: '/api/groups/run/rate', body: { rating: 1 } }
    ]) {
      const r = await invokeApp(app, { ...req, token: 'tok-marta' });
      assert.equal(r.status, 403, `Expected 403 for non-member on ${req.url}`);
    }

    // Non-host member ('me') blocked from host-only actions on 'run'
    for (const req of [
      { method: 'POST', url: '/api/groups/run/pause' },
      { method: 'POST', url: '/api/groups/run/transfer', body: { newHost: 'kofi' } },
      { method: 'POST', url: '/api/groups/run/kick', body: { userId: 'kofi' } },
      { method: 'POST', url: '/api/groups/run/delete' },
      { method: 'POST', url: '/api/groups/run/invite/rotate' }
    ]) {
      const r = await invokeApp(app, { ...req, token: 'tok-me' });
      assert.equal(r.status, 403, `Expected 403 for non-host on ${req.url}`);
    }

    // Host cannot leave or kick themselves
    assert.equal((await invokeApp(app, { method: 'POST', url: '/api/groups/run/leave', token: 'tok-lena' })).status, 400);
    assert.equal((await invokeApp(app, { method: 'POST', url: '/api/groups/run/kick', token: 'tok-lena', body: { userId: 'lena' } })).status, 400);

    // Self-target validation on friend, block, report, DM
    assert.equal((await invokeApp(app, { method: 'POST', url: '/api/friends/me/toggle', token: 'tok-me' })).status, 400);
    assert.equal((await invokeApp(app, { method: 'POST', url: '/api/blocks/me/toggle', token: 'tok-me' })).status, 400);
    assert.equal((await invokeApp(app, { method: 'POST', url: '/api/dms/me', token: 'tok-me', body: { text: 'hi' } })).status, 400);

    // Blocking a groupmate blocks DMs in BOTH directions
    await invokeApp(app, { method: 'POST', url: '/api/blocks/kofi/toggle', token: 'tok-me' });
    assert.equal((await invokeApp(app, { method: 'POST', url: '/api/dms/kofi', token: 'tok-me', body: { text: 'blocked' } })).status, 403);
    assert.equal((await invokeApp(app, { method: 'POST', url: '/api/dms/me', token: 'tok-kofi', body: { text: 'blocked back' } })).status, 403);
  } finally {
    app.closeSse();
    await db.close();
  }
});

test('security: cross-user privacy and calendar feed access control', async () => {
  const { db, app } = await makeApp();
  try {
    const meState = await invokeApp(app, { url: '/api/state', token: 'tok-me' });
    // Other users never leak calendarToken or private homeLat/homeLng
    for (const [uid, p] of Object.entries(meState.data.people)) {
      assert.equal('calendarToken' in p, false, `calendarToken leaked on ${uid}`);
      assert.equal('homeLat' in p, false, `homeLat leaked on ${uid}`);
      assert.equal('homeLng' in p, false, `homeLng leaked on ${uid}`);
    }

    // Non-member ('me' on 'games') does not receive inviteToken, spot, or chat
    const games = meState.data.groups.find(g => g.id === 'games');
    assert.equal(games.inviteToken, null);
    assert.equal(games.spot, '');
    assert.deepEqual(games.chat, []);

    // Invalid personal calendar token returns 404
    const badCal = await invokeApp(app, { url: '/api/calendar/not-a-real-token-123456.ics' });
    assert.equal(badCal.status, 404);

    // Unauthorized access to friends-only group calendar returns 403
    const privCal = await invokeApp(app, { url: '/api/groups/boulder/calendar.ics', token: 'tok-marta' });
    assert.equal(privCal.status, 403);
  } finally {
    app.closeSse();
    await db.close();
  }
});

test('security: hardened response headers, per-request IDs, and a CSP that pins the inline theme script by hash', async () => {
  const { db, app } = await makeApp();
  try {
    const home = await invokeApp(app, { url: '/' });
    assert.equal(home.status, 200);
    assert.equal(home.headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(home.headers['X-Frame-Options'], 'DENY');
    assert.equal(home.headers['Referrer-Policy'], 'strict-origin-when-cross-origin');
    assert.match(home.headers['X-Request-Id'], /^[0-9a-f-]{36}$/);
    assert.match(home.headers['Content-Security-Policy'], /frame-ancestors 'none'/);
    assert.match(home.headers['Content-Security-Policy'], /script-src 'self' 'sha256-/);
    assert.equal(home.headers['Strict-Transport-Security'], undefined);

    // API responses are never cached and carry the same hardening headers
    const state = await invokeApp(app, { url: '/api/state' });
    assert.equal(state.headers['Cache-Control'], 'no-store');
    assert.equal(state.headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(state.headers['Content-Security-Policy'], undefined);

    // Open Graph pages ship their own strict CSP with a per-response script hash
    const og = await invokeApp(app, { url: '/g/tokyo-photo' });
    assert.match(og.headers['Content-Security-Policy'], /^default-src 'none'; script-src 'sha256-/);

    // HSTS is only sent over HTTPS (direct TLS socket or trusted proxy header), never over plain HTTP
    const plain = await invokeApp(app, { url: '/healthz' });
    assert.equal(plain.headers['Strict-Transport-Security'], undefined);
  } finally {
    app.closeSse();
    await db.close();
  }

  const db2 = await createTestDb();
  const app2 = createApp(db2, { env: { TRUST_PROXY: 'true' } });
  try {
    const res = await invokeApp(app2, { url: '/healthz', headers: { 'x-forwarded-proto': 'https' } });
    assert.match(res.headers['Strict-Transport-Security'], /max-age=31536000/);
  } finally {
    app2.closeSse();
    await db2.close();
  }
});

test('security: rate limiting returns 429 with Retry-After per bucket and exempts health checks', async () => {
  const db = await createTestDb();
  const tokens = await linkSeededUsers(db, 'rl');
  const app = createApp(db, {
    verifyAccessToken: createTestVerifier(tokens),
    rateLimit: { read: 3, write: 2, heavy: 1 }
  });
  try {
    for (let i = 0; i < 3; i++) {
      assert.equal((await invokeApp(app, { url: '/api/state' })).status, 200);
    }
    const limited = await invokeApp(app, { url: '/api/state' });
    assert.equal(limited.status, 429);
    assert.equal(limited.data.code, 'rate_limited');
    assert.ok(Number(limited.headers['Retry-After']) >= 1);

    // Health checks and static files are never throttled
    for (let i = 0; i < 6; i++) {
      assert.equal((await invokeApp(app, { url: '/healthz' })).status, 200);
      assert.equal((await invokeApp(app, { url: '/manifest.webmanifest' })).status, 200);
    }

    // Heavy endpoints (create group / report) have their own stricter bucket
    const first = await invokeApp(app, {
      method: 'POST',
      url: '/api/reports',
      token: 'tok-me',
      body: { targetType: 'group', targetId: 'run', reason: 'Spam' }
    });
    assert.equal(first.status, 201);
    const second = await invokeApp(app, {
      method: 'POST',
      url: '/api/reports',
      token: 'tok-me',
      body: { targetType: 'group', targetId: 'run', reason: 'Spam' }
    });
    assert.equal(second.status, 429);
  } finally {
    app.closeSse();
    await db.close();
  }

  // Rate limiting can be disabled explicitly
  const db2 = await createTestDb();
  const open = createApp(db2, { rateLimit: false });
  try {
    for (let i = 0; i < 5; i++) {
      assert.equal((await invokeApp(open, { url: '/api/state' })).status, 200);
    }
  } finally {
    open.closeSse();
    await db2.close();
  }
});

test('security: structured logs redact calendar tokens and query strings, and 500s never leak internals', async () => {
  const db = await createTestDb();
  const entries = [];
  const app = createApp(db, { logger: entry => entries.push(entry) });
  try {
    await invokeApp(app, { url: '/api/calendar/not-a-real-token-123456.ics?ticket=SECRET' });
    const calLog = entries.find(e => e.path?.startsWith('/api/calendar/'));
    assert.equal(calLog.path, '/api/calendar/:token.ics');
    assert.equal(calLog.status, 404);
    assert.equal(calLog.method, 'GET');
    assert.ok(Number.isInteger(calLog.ms));
    assert.ok(calLog.id);
    assert.equal(JSON.stringify(entries).includes('SECRET'), false);
    assert.equal(JSON.stringify(entries).includes('not-a-real-token'), false);
  } finally {
    app.closeSse();
  }

  const broken = { ...db, one: async () => { throw new Error('relation "secret_table" does not exist'); } };
  const failing = createApp(broken, { logger: entry => entries.push(entry) });
  try {
    const res = await invokeApp(failing, { url: '/healthz' });
    assert.equal(res.status, 500);
    assert.equal(res.data.error, 'Internal server error');
    assert.ok(res.data.requestId);
    assert.equal(res.text.includes('secret_table'), false);
    const errLog = entries.find(e => e.level === 'error');
    assert.match(errLog.msg, /secret_table/);
    assert.equal(errLog.id, res.data.requestId);
  } finally {
    failing.closeSse();
    await db.close();
  }
});
