import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { AuthError } from '../src/auth.js';
import { createDb } from '../src/db.js';
import { createApp } from '../src/server.js';

function linkSeededUsers(db) {
  const rows = db.prepare('SELECT id, name, verified FROM users').all();
  const upd = db.prepare('UPDATE users SET auth0_sub = ? WHERE id = ?');
  const tokens = {};
  for (const r of rows) {
    const sub = `auth0|sec-${r.id}`;
    upd.run(sub, r.id);
    tokens[`tok-${r.id}`] = {
      sub,
      name: r.name,
      email: `${r.id}@example.com`,
      emailVerified: Boolean(r.verified)
    };
  }
  return tokens;
}

function invokeApp(app, { method = 'GET', url = '/', headers = {}, body = null, token = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = {
      host: 'localhost',
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers
    };
    req[Symbol.asyncIterator] = async function* () {
      if (body !== null && body !== undefined) {
        yield Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
      }
    };
    const chunks = [];
    let statusCode = 200;
    let resHeaders = {};
    const res = {
      writeHead(code, hdrs = {}) { statusCode = code; resHeaders = { ...resHeaders, ...hdrs }; },
      write(chunk) { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')); },
      end(chunk) {
        if (chunk) this.write(chunk);
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        if ((resHeaders['Content-Type'] || '').includes('application/json')) {
          try { data = JSON.parse(text); } catch {}
        }
        resolve({ status: statusCode, headers: resHeaders, text, data });
      }
    };
    Promise.resolve(app(req, res)).catch(reject);
  });
}

function makeApp() {
  const db = createDb(':memory:');
  const tokens = linkSeededUsers(db);
  const app = createApp(db, {
    allowDemoReset: false,
    verifyAccessToken: async tok => {
      if (!tokens[tok]) throw new AuthError('Invalid token', 401, 'invalid_token');
      return tokens[tok];
    }
  });
  return { db, app };
}

test('security: path traversal, malformed JSON, payload size limit, unknown API, and disabled demo reset', async () => {
  const { db, app } = makeApp();
  try {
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
    db.close();
  }
});

test('security: Open Graph /g/:id escapes HTML in group names and descriptions', async () => {
  const { db, app } = makeApp();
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
    db.close();
  }
});

test('security: authorization boundaries for non-members, non-hosts, self-actions, and bi-directional blocks', async () => {
  const { db, app } = makeApp();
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
    db.close();
  }
});

test('security: cross-user privacy and calendar feed access control', async () => {
  const { db, app } = makeApp();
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
    db.close();
  }
});
