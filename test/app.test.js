import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { AuthError, createAuthVerifier } from '../src/auth.js';
import { createDb } from '../src/db.js';
import { createApp } from '../src/server.js';
import { generateIcs, generateUserCalendarIcs } from '../src/ics.js';
import {
  isInRatingWindow,
  lastSessionDate,
  nextSessionDate,
  ymd
} from '../public/schedule.js';

function createMockReq({ method = 'GET', url = '/', headers = {}, body = null }) {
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

function linkSeededUsersToAuth0(db) {
  const rows = db.prepare('SELECT id, name, verified FROM users').all();
  const upd = db.prepare('UPDATE users SET auth0_sub = ? WHERE id = ?');
  const tokens = {};
  for (const r of rows) {
    const sub = `auth0|seed-${r.id}`;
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

function createTestVerifier(tokenMap) {
  return async function verifyAccessToken(token) {
    const claims = tokenMap[token];
    if (!claims) throw new AuthError('Invalid or expired access token', 401, 'invalid_token');
    return claims;
  };
}

function invokeApp(app, { method = 'GET', url = '/', headers = {}, body = null, token = null } = {}) {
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

test('schedule helpers: weekly rating window opens for 6h after session ends', () => {
  const g = { date: '2026-11-24', time: '18:30', duration: 60, weekly: true, pausedUntil: null };
  const during = new Date('2026-11-24T19:00:00').getTime();
  assert.equal(isInRatingWindow(g, during), false);

  const twoHoursAfter = new Date('2026-11-24T21:30:00').getTime();
  assert.equal(isInRatingWindow(g, twoHoursAfter), true);
  assert.equal(ymd(lastSessionDate(g, twoHoursAfter)), '2026-11-24');
  assert.equal(ymd(nextSessionDate(g, twoHoursAfter)), '2026-12-01');

  const sevenHoursAfter = new Date('2026-11-25T02:31:00').getTime();
  assert.equal(isInRatingWindow(g, sevenHoursAfter), false);
});

test('schedule helpers: nextSessionDate skips paused dates when requested', () => {
  const g = { date: '2026-11-24', time: '18:30', duration: 60, weekly: true, pausedUntil: '2026-12-02' };
  const now = new Date('2026-11-23T10:00:00').getTime();
  assert.equal(ymd(nextSessionDate(g, now, false)), '2026-11-24');
  assert.equal(ymd(nextSessionDate(g, now, true)), '2026-12-08');
});

test('database migration backfills legacy common.db schemas safely', () => {
  const dir = mkdtempSync(join(tmpdir(), 'common-mig-'));
  const dbPath = join(dir, 'legacy.db');
  try {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, since TEXT NOT NULL, new_here INTEGER NOT NULL DEFAULT 1, verified INTEGER NOT NULL DEFAULT 0, area TEXT NOT NULL DEFAULT 'Bergheim', languages TEXT NOT NULL DEFAULT '["English"]', interests TEXT NOT NULL DEFAULT '[]', availability TEXT NOT NULL DEFAULT '[]', intro TEXT NOT NULL DEFAULT '');
      CREATE TABLE groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, cat TEXT NOT NULL, date TEXT NOT NULL, time TEXT NOT NULL, duration INTEGER NOT NULL, weekly INTEGER NOT NULL DEFAULT 1, desc TEXT NOT NULL DEFAULT '', place TEXT NOT NULL, area TEXT NOT NULL, spot TEXT NOT NULL DEFAULT '', lang TEXT NOT NULL DEFAULT '["English"]', cost INTEGER NOT NULL DEFAULT 0, size INTEGER NOT NULL DEFAULT 6, host TEXT NOT NULL, friends_only INTEGER NOT NULL DEFAULT 0, lat REAL NOT NULL, lng REAL NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE memberships (group_id TEXT NOT NULL, user_id TEXT NOT NULL, rsvp TEXT, joined_at INTEGER NOT NULL, PRIMARY KEY (group_id, user_id));
      INSERT INTO users (id, name, since) VALUES ('me', 'Alex', '2 weeks ago');
      INSERT INTO groups (id, name, cat, date, time, duration, place, area, host, lat, lng, created_at) VALUES ('g1', 'Test Run', 'running', '2026-12-01', '18:00', 45, 'Park', 'Bergheim', 'me', 49.4, 8.69, 1000);
      INSERT INTO memberships (group_id, user_id, rsvp, joined_at) VALUES ('g1', 'me', 'going', 1000);
    `);
    legacy.close();

    const migrated = createDb(dbPath);
    const att = migrated.prepare("SELECT * FROM session_attendance WHERE group_id = 'g1' AND user_id = 'me'").get();
    assert.ok(att);
    assert.equal(att.rsvp, 'going');

    const userRow = migrated.prepare("SELECT auth0_sub, calendar_token FROM users WHERE id = 'me'").get();
    assert.equal(userRow.auth0_sub, null);
    assert.ok(typeof userRow.calendar_token === 'string' && userRow.calendar_token.length >= 16);
    migrated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Auth0 verifier validates access tokens via /userinfo with caching and rejects invalid tokens', async () => {
  let calls = 0;
  const verifier = createAuthVerifier({
    config: { configured: true, domain: 'tenant.us.auth0.com', clientId: 'cid123', audience: '' },
    fetchImpl: async (url, init) => {
      calls++;
      assert.equal(url, 'https://tenant.us.auth0.com/userinfo');
      if (init.headers.Authorization === 'Bearer valid-tok') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            sub: 'auth0|user1',
            name: 'Sam Rivera',
            email: 'sam@example.com',
            email_verified: true
          })
        };
      }
      return { ok: false, status: 401, json: async () => ({}) };
    }
  });

  const c1 = await verifier.verifyAccessToken('valid-tok');
  const c2 = await verifier.verifyAccessToken('valid-tok');
  assert.equal(c1.sub, 'auth0|user1');
  assert.equal(c1.emailVerified, true);
  assert.equal(c2.sub, 'auth0|user1');
  assert.equal(calls, 1);

  await assert.rejects(() => verifier.verifyAccessToken('bad-tok'), err => err instanceof AuthError && err.status === 401);
});

test('Auth0 security: public state redacts private data, blocks X-User-Id spoofing, auto-provisions users, and blocks self-verification', async () => {
  const db = createDb(':memory:');
  const tokens = linkSeededUsersToAuth0(db);
  tokens['tok-newcomer'] = {
    sub: 'auth0|brand-new-user',
    name: 'Sam Munich',
    email: 'sam@example.com',
    emailVerified: false
  };

  const app = createApp(db, {
    authConfig: { configured: true, domain: 'tenant.us.auth0.com', clientId: 'cid123', audience: '' },
    verifyAccessToken: createTestVerifier(tokens)
  });

  try {
    // Public auth config exposes only public SPA fields
    const cfgRes = await invokeApp(app, { url: '/api/auth/config' });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.data.configured, true);
    assert.equal(cfgRes.data.domain, 'tenant.us.auth0.com');
    assert.equal(cfgRes.data.clientId, 'cid123');
    assert.equal('clientSecret' in cfgRes.data, false);

    // Signed-out GET /api/state returns public discovery state with private fields redacted
    const pubRes = await invokeApp(app, { url: '/api/state' });
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.data.authenticated, false);
    assert.equal(pubRes.data.me, null);
    assert.ok(pubRes.data.groups.length > 0);
    assert.ok(pubRes.data.groups.every(g => g.friendsOnly === false));
    assert.ok(pubRes.data.groups.every(g => g.chat.length === 0 && g.spot === ''));

    // X-User-Id / ?user= spoofing is completely ignored and rejected on protected endpoints
    const spoofPatch = await invokeApp(app, {
      method: 'PATCH',
      url: '/api/groups/run?user=lena',
      headers: { 'x-user-id': 'lena' },
      body: { icebreaker: 'Hacked?' }
    });
    assert.equal(spoofPatch.status, 401);

    const spoofJoin = await invokeApp(app, {
      method: 'POST',
      url: '/api/groups/run/join',
      headers: { 'x-user-id': 'me' }
    });
    assert.equal(spoofJoin.status, 401);

    // Invalid Bearer token on /api/state returns 401
    const badState = await invokeApp(app, { url: '/api/state', token: 'forged-token' });
    assert.equal(badState.status, 401);

    // First-time Auth0 user is auto-provisioned from verified sub
    const newState = await invokeApp(app, { url: '/api/state', token: 'tok-newcomer' });
    assert.equal(newState.status, 200);
    assert.equal(newState.data.authenticated, true);
    assert.equal(newState.data.me.name, 'Sam Munich');
    assert.equal(newState.data.me.verified, false);
    assert.ok(newState.data.me.calendarToken);
    assert.equal('auth0_sub' in newState.data.me, false);
    assert.equal('calendarToken' in newState.data.people[newState.data.me.id], false);

    // PATCH /api/me cannot self-verify
    const selfVerifyRes = await invokeApp(app, {
      method: 'PATCH',
      url: '/api/me',
      token: 'tok-newcomer',
      body: { verified: true, city: 'Munich', area: 'Schwabing', homeLat: 48.165, homeLng: 11.586 }
    });
    assert.equal(selfVerifyRes.status, 200);
    assert.equal(selfVerifyRes.data.me.verified, false);
    assert.equal(selfVerifyRes.data.me.city, 'Munich');

    // Non-host cannot patch a group (403)
    const nonHostPatch = await invokeApp(app, {
      method: 'PATCH',
      url: '/api/groups/run',
      token: 'tok-newcomer',
      body: { icebreaker: 'Not my group' }
    });
    assert.equal(nonHostPatch.status, 403);

    // POST /api/reset is disabled by default (403)
    const resetRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/reset',
      token: 'tok-me'
    });
    assert.equal(resetRes.status, 403);
  } finally {
    app.closeSse();
    db.close();
  }
});

test('API lifecycle: join, RSVP, arrival note, welcome buddy, chat, co-host, waitlist promotion & spin-off', async () => {
  const db = createDb(':memory:');
  const tokens = linkSeededUsersToAuth0(db);
  tokens['tok-sam'] = {
    sub: 'auth0|sam-munich',
    name: 'Sam',
    email: 'sam@example.com',
    emailVerified: true
  };
  const app = createApp(db, { verifyAccessToken: createTestVerifier(tokens) });
  try {
    // 1. Join 'sketch' (me is not pre-seeded there) and confirm showIntro, then RSVP on 'run'
    const joinRes = await invokeApp(app, { method: 'POST', url: '/api/groups/sketch/join', token: 'tok-me' });
    assert.equal(joinRes.status, 200);
    assert.equal(joinRes.data.showIntro, true);

    const rsvpRes = await invokeApp(app, { method: 'POST', url: '/api/groups/run/rsvp', body: { status: 'going' }, token: 'tok-me' });
    assert.equal(rsvpRes.status, 200);
    const runGroup = rsvpRes.data.groups.find(g => g.id === 'run');
    assert.equal(runGroup.rsvp.me, 'going');
    assert.ok(rsvpRes.data.me.meetupsAttended >= 1);

    // 2. Arrival check-in with note & noteOnly update
    const arr1 = await invokeApp(app, {
      method: 'POST',
      url: '/api/groups/run/arrive',
      body: { note: 'Blue jacket by bridge' },
      token: 'tok-me'
    });
    assert.equal(arr1.status, 200);
    let gRun = arr1.data.groups.find(g => g.id === 'run');
    assert.ok(gRun.arrived.me);
    assert.equal(gRun.arrivalNotes.me, 'Blue jacket by bridge');

    const arr2 = await invokeApp(app, {
      method: 'POST',
      url: '/api/groups/run/arrive',
      body: { noteOnly: true, note: 'Red cap under the tree' },
      token: 'tok-me'
    });
    gRun = arr2.data.groups.find(g => g.id === 'run');
    assert.equal(gRun.arrivalNotes.me, 'Red cap under the tree');

    // 3. Welcome buddy toggle
    const buddyRes = await invokeApp(app, { method: 'POST', url: '/api/groups/run/welcome-buddy', token: 'tok-me' });
    gRun = buddyRes.data.groups.find(g => g.id === 'run');
    assert.ok(gRun.welcomeBuddies.includes('me'));

    // 4. Host edits icebreaker, tips & sets co-host
    const patchRes = await invokeApp(app, {
      method: 'PATCH',
      url: '/api/groups/run',
      body: { icebreaker: 'Favourite trail?', tips: 'Bring headlamp', coHost: 'me' },
      token: 'tok-lena'
    });
    assert.equal(patchRes.status, 200);
    gRun = patchRes.data.groups.find(g => g.id === 'run');
    assert.equal(gRun.icebreaker, 'Favourite trail?');
    assert.equal(gRun.tips, 'Bring headlamp');
    assert.equal(gRun.coHost, 'me');

    // 5. Waitlist auto-promotion & notification on 'cook' (seeded full with mei, david waiting)
    const leaveRes = await invokeApp(app, { method: 'POST', url: '/api/groups/cook/leave', token: 'tok-amir' });
    assert.equal(leaveRes.status, 200);
    const meiState = await invokeApp(app, { url: '/api/state', token: 'tok-mei' });
    const cookAsMei = meiState.data.groups.find(g => g.id === 'cook');
    assert.ok(cookAsMei.members.includes('mei'));
    assert.ok(meiState.data.notifications.some(n => n.type === 'waitlist_promoted' && n.groupId === 'cook'));

    // 6. Spin-off group invites remaining waitlisted peer ('david')
    const spinoffRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/groups',
      token: 'tok-me',
      body: {
        name: 'Cook & Share (Table 2)',
        cat: 'cooking',
        date: '2026-12-04',
        time: '19:00',
        place: 'Bergheim Kitchen',
        city: 'Heidelberg',
        spinoffFrom: 'cook'
      }
    });
    assert.equal(spinoffRes.status, 201);
    const davidState = await invokeApp(app, { url: '/api/state', token: 'tok-david' });
    assert.ok(davidState.data.notifications.some(n => n.type === 'spinoff_invite'));

    // 7. New Auth0 user sets home city in Munich and creates a group
    const samPatch = await invokeApp(app, {
      method: 'PATCH',
      url: '/api/me',
      token: 'tok-sam',
      body: { city: 'Munich', area: 'Schwabing', homeLat: 48.165, homeLng: 11.586 }
    });
    assert.equal(samPatch.status, 200);
    assert.equal(samPatch.data.me.city, 'Munich');
    assert.equal(samPatch.data.me.verified, true);

    const munichGroup = await invokeApp(app, {
      method: 'POST',
      url: '/api/groups',
      token: 'tok-sam',
      body: {
        name: 'Englischer Garten Run',
        cat: 'running',
        date: '2026-12-03',
        time: '18:00',
        place: 'Monopteros',
        city: 'Munich',
        area: 'Schwabing',
        lat: 48.159,
        lng: 11.592,
        langLevel: 'beginner'
      }
    });
    assert.equal(munichGroup.status, 201);
    const created = munichGroup.data.state.groups.find(g => g.id === munichGroup.data.id);
    assert.equal(created.city, 'Munich');
    assert.equal(created.langLevel, 'beginner');
    assert.ok(created.distKm < 2);
  } finally {
    app.closeSse();
    db.close();
  }
});

test('post-meetup rating API works within 6h after weekly session ends', async () => {
  const db = createDb(':memory:');
  const tokens = linkSeededUsersToAuth0(db);
  const runRow = db.prepare("SELECT * FROM groups WHERE id = 'run'").get();
  const sessEnd = new Date(`${runRow.date}T${runRow.time}:00`).getTime() + runRow.duration * 60000;
  let fakeNow = sessEnd + 2 * 3600000;

  const app = createApp(db, {
    now: () => fakeNow,
    verifyAccessToken: createTestVerifier(tokens)
  });
  try {
    const stateRes = await invokeApp(app, { url: '/api/state', token: 'tok-lena' });
    const run = stateRes.data.groups.find(g => g.id === 'run');
    assert.equal(run.inRatingWindow, true);
    assert.ok(run.lastSessionAttendees.includes('kofi'));

    const rateRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/groups/run/rate',
      token: 'tok-lena',
      body: { rating: 1 }
    });
    assert.equal(rateRes.status, 200);
    assert.equal(rateRes.data.groups.find(g => g.id === 'run').myRating, 1);

    fakeNow = sessEnd + 7 * 3600000;
    const lateRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/groups/run/rate',
      token: 'tok-kofi',
      body: { rating: 1 }
    });
    assert.equal(lateRes.status, 400);
  } finally {
    app.closeSse();
    db.close();
  }
});

test('ICS calendar feeds use per-user calendar tokens with RRULE, EXDATE, and token rotation', async () => {
  const db = createDb(':memory:');
  const tokens = linkSeededUsersToAuth0(db);
  const app = createApp(db, { verifyAccessToken: createTestVerifier(tokens) });
  try {
    await invokeApp(app, { method: 'POST', url: '/api/groups/run/join', token: 'tok-me' });
    await invokeApp(app, { method: 'POST', url: '/api/groups/run/rsvp', body: { status: 'skip' }, token: 'tok-me' });
    await invokeApp(app, { method: 'POST', url: '/api/groups/focus/join', token: 'tok-me' });
    await invokeApp(app, { method: 'POST', url: '/api/groups/focus/pause', token: 'tok-priya' });

    const meState = await invokeApp(app, { url: '/api/state', token: 'tok-me' });
    const calToken = meState.data.me.calendarToken;
    assert.ok(calToken && calToken.length >= 16);

    const singleRes = await invokeApp(app, { url: `/api/groups/run/calendar.ics?token=${encodeURIComponent(calToken)}` });
    assert.equal(singleRes.status, 200);
    assert.match(singleRes.text, /RRULE:FREQ=WEEKLY/);
    assert.match(singleRes.text, /EXDATE;TZID=Europe\/Berlin:/);

    // Old unauthenticated /api/users/:id/calendar.ics endpoint is removed
    const legacyRes = await invokeApp(app, { url: '/api/users/me/calendar.ics' });
    assert.equal(legacyRes.status, 404);

    // Token-based personal feed succeeds
    const userRes = await invokeApp(app, { url: `/api/calendar/${encodeURIComponent(calToken)}.ics` });
    assert.equal(userRes.status, 200);
    assert.match(userRes.text, /SUMMARY:Easy Tuesday Run/);
    assert.match(userRes.text, /SUMMARY:Focus & Coffee/);
    assert.match(userRes.text, /EXDATE;TZID=Europe\/Berlin:/);

    // Rotating token invalidates old feed URL and activates new one
    const rotRes = await invokeApp(app, { method: 'POST', url: '/api/me/calendar-token/rotate', token: 'tok-me' });
    assert.equal(rotRes.status, 200);
    const newToken = rotRes.data.me.calendarToken;
    assert.notEqual(newToken, calToken);

    const oldFeedRes = await invokeApp(app, { url: `/api/calendar/${encodeURIComponent(calToken)}.ics` });
    assert.equal(oldFeedRes.status, 404);
    const newFeedRes = await invokeApp(app, { url: `/api/calendar/${encodeURIComponent(newToken)}.ics` });
    assert.equal(newFeedRes.status, 200);

    const sample = {
      id: 'x', name: 'Test', desc: 'Desc', place: 'Cafe', area: 'Altstadt',
      date: '2026-12-01', time: '18:00', duration: 60, weekly: true,
      pausedUntil: '2026-12-10', skippedDates: ['2026-12-15']
    };
    const raw = generateIcs(sample, { nowTs: new Date('2026-11-30T10:00:00').getTime() });
    assert.match(raw, /EXDATE;TZID=Europe\/Berlin:20261201T180000,20261208T180000,20261215T180000/);
    const combined = generateUserCalendarIcs({ name: 'Alex' }, [sample], { nowTs: new Date('2026-11-30T10:00:00').getTime() });
    assert.match(combined, /X-WR-CALNAME:Common Meetups \(Alex\)/);
  } finally {
    app.closeSse();
    db.close();
  }
});

test('SSE /api/events requires single-use ticket and broadcasts state_changed on chat message', async () => {
  const db = createDb(':memory:');
  const tokens = linkSeededUsersToAuth0(db);
  const app = createApp(db, { verifyAccessToken: createTestVerifier(tokens) });
  try {
    // Missing ticket rejected with 401
    const noTicketRes = await invokeApp(app, { url: '/api/events?user=me' });
    assert.equal(noTicketRes.status, 401);

    // Ticket issuance requires auth
    const unauthTicket = await invokeApp(app, { method: 'POST', url: '/api/events/ticket' });
    assert.equal(unauthTicket.status, 401);

    const ticketRes = await invokeApp(app, { method: 'POST', url: '/api/events/ticket', token: 'tok-me' });
    assert.equal(ticketRes.status, 200);
    assert.ok(ticketRes.data.ticket);

    const req = createMockReq({ method: 'GET', url: `/api/events?ticket=${encodeURIComponent(ticketRes.data.ticket)}` });
    const stream = new PassThrough();
    let status = 0;
    const chunks = [];
    stream.on('data', d => chunks.push(d.toString('utf8')));
    const res = {
      writeHead(code) { status = code; },
      write(chunk) { stream.write(chunk); },
      end(chunk) { stream.end(chunk); }
    };

    await app(req, res);
    assert.equal(status, 200);
    assert.match(chunks.join(''), /"type":"connected"/);

    // Reusing the same ticket is rejected with 401
    const reuseRes = await invokeApp(app, { url: `/api/events?ticket=${encodeURIComponent(ticketRes.data.ticket)}` });
    assert.equal(reuseRes.status, 401);

    await invokeApp(app, {
      method: 'POST',
      url: '/api/groups/run/messages',
      token: 'tok-lena',
      body: { text: 'Live update test!' }
    });

    const combined = chunks.join('');
    assert.match(combined, /"type":"state_changed"/);
    assert.match(combined, /"groupId":"run"/);

    req.emit('close');
  } finally {
    app.closeSse();
    db.close();
  }
});

test('host group management: edit full details, remove member, delete group, and enforce host-only 403s', async () => {
  const db = createDb(':memory:');
  const tokens = linkSeededUsersToAuth0(db);
  const app = createApp(db, { verifyAccessToken: createTestVerifier(tokens) });
  try {
    // Host ('lena') edits full details of 'run'
    const editRes = await invokeApp(app, {
      method: 'PATCH',
      url: '/api/groups/run',
      token: 'tok-lena',
      body: { name: 'Neckar Tempo Run', place: 'Alte Brücke', size: 8, cost: 2 }
    });
    assert.equal(editRes.status, 200);
    const edited = editRes.data.groups.find(g => g.id === 'run');
    assert.equal(edited.name, 'Neckar Tempo Run');
    assert.equal(edited.place, 'Alte Brücke');
    assert.equal(edited.size, 8);
    assert.equal(edited.cost, 2);

    // Non-host ('kofi') cannot kick or delete
    const badKick = await invokeApp(app, {
      method: 'POST',
      url: '/api/groups/run/kick',
      token: 'tok-kofi',
      body: { userId: 'me' }
    });
    assert.equal(badKick.status, 403);

    const badDelete = await invokeApp(app, {
      method: 'POST',
      url: '/api/groups/run/delete',
      token: 'tok-kofi'
    });
    assert.equal(badDelete.status, 403);

    // Host removes member ('kofi')
    const kickRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/groups/run/kick',
      token: 'tok-lena',
      body: { userId: 'kofi' }
    });
    assert.equal(kickRes.status, 200);
    assert.equal(kickRes.data.groups.find(g => g.id === 'run').members.includes('kofi'), false);

    // Host deletes group
    const delRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/groups/run/delete',
      token: 'tok-lena'
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.groups.some(g => g.id === 'run'), false);
  } finally {
    app.closeSse();
    db.close();
  }
});
