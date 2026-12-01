import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';

import { AuthError, createAuthVerifier } from '../src/auth.js';
import { initDb } from '../src/db.js';
import { createApp } from '../src/server.js';
import { generateIcs, generateUserCalendarIcs } from '../src/ics.js';
import { createAvatarStore } from '../src/storage.js';
import {
  isInRatingWindow,
  lastSessionDate,
  nextSessionDate,
  ymd
} from '../public/schedule.js';
import {
  createMockReq,
  createTestDb,
  createTestVerifier,
  invokeApp,
  linkSeededUsers
} from './helpers.js';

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

test('PostgreSQL initDb is idempotent and backfills missing calendar and invite tokens', async () => {
  const db = await createTestDb({ seed: false });
  try {
    await db.query("INSERT INTO public.users (id, name, since) VALUES ('me', 'Alex', '2 weeks ago')");
    await db.query(
      `INSERT INTO public.groups (id, name, cat, date, time, duration, place, area, host, lat, lng, created_at)
       VALUES ('g1', 'Test Run', 'running', '2026-12-01', '18:00', 45, 'Park', 'Bergheim', 'me', 49.4, 8.69, 1000)`
    );

    // Re-running initDb must be idempotent and backfill NULL tokens
    await initDb(db, { seed: false });

    const userRow = await db.one("SELECT auth0_sub, calendar_token FROM public.users WHERE id = 'me'");
    assert.equal(userRow.auth0_sub, null);
    assert.ok(typeof userRow.calendar_token === 'string' && userRow.calendar_token.length >= 16);

    const groupRow = await db.one("SELECT invite_token FROM public.groups WHERE id = 'g1'");
    assert.ok(typeof groupRow.invite_token === 'string' && groupRow.invite_token.length >= 16);
  } finally {
    await db.close();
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
  const db = await createTestDb();
  const tokens = await linkSeededUsers(db);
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
    await db.close();
  }
});

test('API lifecycle: join, RSVP, arrival note, welcome buddy, chat, co-host, waitlist promotion & spin-off', async () => {
  const db = await createTestDb();
  const tokens = await linkSeededUsers(db);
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
    await db.close();
  }
});

test('post-meetup rating API works within 6h after weekly session ends', async () => {
  const db = await createTestDb();
  const tokens = await linkSeededUsers(db);
  const runRow = await db.one("SELECT * FROM public.groups WHERE id = 'run'");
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
    await db.close();
  }
});

test('ICS calendar feeds use per-user calendar tokens with RRULE, EXDATE, and token rotation', async () => {
  const db = await createTestDb();
  const tokens = await linkSeededUsers(db);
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
    await db.close();
  }
});

test('SSE /api/events requires single-use ticket and broadcasts state_changed on chat message', async () => {
  const db = await createTestDb();
  const tokens = await linkSeededUsers(db);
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
    await db.close();
  }
});

test('host group management: edit full details, remove member, delete group, and enforce host-only 403s', async () => {
  const db = await createTestDb();
  const tokens = await linkSeededUsers(db);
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
    await db.close();
  }
});

test('global countries & safety: any country on profile/groups, blocking hides chat messages, and reports persist', async () => {
  const db = await createTestDb();
  const tokens = await linkSeededUsers(db);
  tokens['tok-tokyo'] = {
    sub: 'auth0|tokyo-user',
    name: 'Kenji',
    email: 'kenji@example.com',
    emailVerified: true
  };
  const app = createApp(db, { verifyAccessToken: createTestVerifier(tokens) });
  try {
    // 0. Newly provisioned user starts with onboardingCompleted = false (and private field omitted from people)
    const initialRes = await invokeApp(app, { method: 'GET', url: '/api/state', token: 'tok-tokyo' });
    assert.equal(initialRes.status, 200);
    assert.equal(initialRes.data.me.onboardingCompleted, false);
    assert.equal(initialRes.data.people[initialRes.data.me.id].onboardingCompleted, undefined);

    const obRes = await invokeApp(app, {
      method: 'PATCH',
      url: '/api/me',
      token: 'tok-tokyo',
      body: { onboardingCompleted: true }
    });
    assert.equal(obRes.status, 200);
    assert.equal(obRes.data.me.onboardingCompleted, true);
    assert.deepEqual(obRes.data.me.interests, []);
    assert.deepEqual(obRes.data.me.availability, []);

    const afterObRes = await invokeApp(app, { method: 'GET', url: '/api/state', token: 'tok-tokyo' });
    assert.equal(afterObRes.status, 200);
    assert.equal(afterObRes.data.me.onboardingCompleted, true);

    // 1. User selects any country (Japan / Tokyo) via ISO code or full name
    const profRes = await invokeApp(app, {
      method: 'PATCH',
      url: '/api/me',
      token: 'tok-tokyo',
      body: { country: 'JP', city: 'Tokyo', area: 'Shibuya', homeLat: 35.6595, homeLng: 139.7004, languages: ['English', 'Japanese'] }
    });
    assert.equal(profRes.status, 200);
    assert.equal(profRes.data.me.country, 'Japan');
    assert.equal(profRes.data.me.city, 'Tokyo');
    assert.deepEqual(profRes.data.me.languages, ['English', 'Japanese']);

    // Leaving optional neighbourhood blank when changing city falls back to the new city
    const blankAreaRes = await invokeApp(app, {
      method: 'PATCH',
      url: '/api/me',
      token: 'tok-tokyo',
      body: { country: 'Russia', city: 'Moscow', area: '', homeLat: 55.7558, homeLng: 37.6173 }
    });
    assert.equal(blankAreaRes.status, 200);
    assert.equal(blankAreaRes.data.me.country, 'Russia');
    assert.equal(blankAreaRes.data.me.city, 'Moscow');
    assert.equal(blankAreaRes.data.me.area, 'Moscow');

    // Restore Tokyo profile for subsequent group creation
    await invokeApp(app, {
      method: 'PATCH',
      url: '/api/me',
      token: 'tok-tokyo',
      body: { country: 'Japan', city: 'Tokyo', area: 'Shibuya', homeLat: 35.6595, homeLng: 139.7004 }
    });

    // 2. User creates a group in Japan
    const grpRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/groups',
      token: 'tok-tokyo',
      body: {
        name: 'Yoyogi Park Run',
        cat: 'running',
        date: '2026-12-05',
        time: '09:00',
        place: 'Yoyogi Park',
        area: 'Shibuya',
        city: 'Tokyo',
        country: 'Japan',
        lat: 35.6717,
        lng: 139.6949,
        lang: ['English', 'Japanese']
      }
    });
    assert.equal(grpRes.status, 201);
    const created = grpRes.data.state.groups.find(g => g.id === grpRes.data.id);
    assert.equal(created.country, 'Japan');
    assert.equal(created.city, 'Tokyo');

    // Public state exposes country on international groups
    const pubState = await invokeApp(app, { url: '/api/state' });
    assert.equal(pubState.data.groups.find(g => g.id === grpRes.data.id).country, 'Japan');

    // ICS location includes country
    const icsRes = await invokeApp(app, { url: `/api/groups/${encodeURIComponent(grpRes.data.id)}/calendar.ics` });
    assert.equal(icsRes.status, 200);
    assert.match(icsRes.text, /LOCATION:Yoyogi Park\\, Shibuya\\, Tokyo\\, Japan/);

    // 3. Blocking a user removes friendship and hides their chat messages
    await invokeApp(app, { method: 'POST', url: '/api/groups/run/messages', token: 'tok-kofi', body: { text: 'Message from Kofi' } });
    const beforeBlock = await invokeApp(app, { url: '/api/state', token: 'tok-me' });
    assert.ok(beforeBlock.data.groups.find(g => g.id === 'run').chat.some(m => m.from === 'kofi'));

    const blockRes = await invokeApp(app, { method: 'POST', url: '/api/blocks/kofi/toggle', token: 'tok-me' });
    assert.equal(blockRes.status, 200);
    assert.ok(blockRes.data.blocked.includes('kofi'));
    assert.equal(blockRes.data.friends.includes('kofi'), false);
    assert.equal(blockRes.data.groups.find(g => g.id === 'run').chat.some(m => m.from === 'kofi'), false);

    // Unblocking restores visibility
    const unblockRes = await invokeApp(app, { method: 'POST', url: '/api/blocks/kofi/toggle', token: 'tok-me' });
    assert.equal(unblockRes.status, 200);
    assert.equal(unblockRes.data.blocked.includes('kofi'), false);
    assert.ok(unblockRes.data.groups.find(g => g.id === 'run').chat.some(m => m.from === 'kofi'));

    // 4. Safety reports validate inputs and persist to PostgreSQL
    const badSelfReport = await invokeApp(app, {
      method: 'POST',
      url: '/api/reports',
      token: 'tok-me',
      body: { targetType: 'user', targetId: 'me', reason: 'Test' }
    });
    assert.equal(badSelfReport.status, 400);

    const repRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/reports',
      token: 'tok-me',
      body: { targetType: 'group', targetId: 'run', reason: 'Spam, ads, or solicitation', details: 'Promotional link' }
    });
    assert.equal(repRes.status, 201);
    assert.equal(repRes.data.ok, true);
    const savedRep = await db.one('SELECT * FROM public.reports WHERE id = $1', [repRes.data.id]);
    assert.equal(savedRep.target_type, 'group');
    assert.equal(savedRep.target_id, 'run');
  } finally {
    app.closeSse();
    await db.close();
  }
});

test('currency, timezone, avatars, invite links, chat polish, DMs, and PWA assets', async () => {
  const db = await createTestDb();
  const tokens = await linkSeededUsers(db);
  tokens['tok-guest'] = {
    sub: 'auth0|invited-guest',
    name: 'Mina',
    email: 'mina@example.com',
    emailVerified: true,
    picture: 'https://cdn.example.com/mina.jpg'
  };
  const app = createApp(db, { verifyAccessToken: createTestVerifier(tokens) });
  try {
    // 1. International seeded groups have local currencies & timezones
    const pub = await invokeApp(app, { url: '/api/state' });
    const tokyoSeed = pub.data.groups.find(g => g.id === 'tokyo-photo');
    assert.ok(tokyoSeed);
    assert.equal(tokyoSeed.country, 'Japan');
    assert.equal(tokyoSeed.currency, 'JPY');
    assert.equal(tokyoSeed.timezone, 'Asia/Tokyo');
    assert.equal(tokyoSeed.cost, 500);

    const tokyoIcs = await invokeApp(app, { url: '/api/groups/tokyo-photo/calendar.ics' });
    assert.equal(tokyoIcs.status, 200);
    assert.match(tokyoIcs.text, /DTSTART;TZID=Asia\/Tokyo:/);
    assert.match(tokyoIcs.text, /Cost: JPY 500 per meetup/);

    // 2. Auth0 picture auto-imports as avatarUrl; PATCH /api/me validates avatars
    const guestState = await invokeApp(app, { url: '/api/state', token: 'tok-guest' });
    assert.equal(guestState.data.me.avatarUrl, 'https://cdn.example.com/mina.jpg');

    const badAvatar = await invokeApp(app, {
      method: 'PATCH',
      url: '/api/me',
      token: 'tok-guest',
      body: { avatarUrl: 'javascript:alert(1)' }
    });
    assert.equal(badAvatar.status, 400);

    const clearAvatar = await invokeApp(app, {
      method: 'PATCH',
      url: '/api/me',
      token: 'tok-guest',
      body: { avatarUrl: '' }
    });
    assert.equal(clearAvatar.status, 200);
    assert.equal(clearAvatar.data.me.avatarUrl, '');

    // 3. Shareable OG page (/g/:id) & Friends-only invite link join + rotation
    const ogPublic = await invokeApp(app, { url: '/g/tokyo-photo' });
    assert.equal(ogPublic.status, 200);
    assert.match(ogPublic.text, /og:title.*Shibuya Dusk Photo Walk/);

    // Friends-only 'boulder' hides title without invite token
    const ogPrivateNoToken = await invokeApp(app, { url: '/g/boulder' });
    assert.equal(ogPrivateNoToken.status, 200);
    assert.equal(ogPrivateNoToken.text.includes('Bergheim Friends Coffee'), false);

    const priyaState = await invokeApp(app, { url: '/api/state', token: 'tok-priya' });
    const boulderToken = priyaState.data.groups.find(g => g.id === 'boulder').inviteToken;
    assert.ok(boulderToken);

    const previewRes = await invokeApp(app, { url: `/api/groups/boulder/invite?token=${encodeURIComponent(boulderToken)}` });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.data.group.name, 'Bergheim Friends Coffee');

    // Guest cannot join friends-only group without token, CAN join with valid inviteToken
    const deniedJoin = await invokeApp(app, { method: 'POST', url: '/api/groups/boulder/join', token: 'tok-guest', body: {} });
    assert.equal(deniedJoin.status, 403);

    const invitedJoin = await invokeApp(app, {
      method: 'POST',
      url: '/api/groups/boulder/join',
      token: 'tok-guest',
      body: { inviteToken: boulderToken }
    });
    assert.equal(invitedJoin.status, 200);
    assert.ok(invitedJoin.data.groups.find(g => g.id === 'boulder').members.includes(guestState.data.me.id));

    // Rotating invite invalidates the old token
    const rotRes = await invokeApp(app, { method: 'POST', url: '/api/groups/boulder/invite/rotate', token: 'tok-priya' });
    assert.equal(rotRes.status, 200);
    const oldPreview = await invokeApp(app, { url: `/api/groups/boulder/invite?token=${encodeURIComponent(boulderToken)}` });
    assert.equal(oldPreview.status, 403);

    // 4. Chat polish: react, edit, pin, delete
    const postMsg = await invokeApp(app, {
      method: 'POST',
      url: '/api/groups/run/messages',
      token: 'tok-me',
      body: { text: 'Bringing snacks!' }
    });
    const runChat = postMsg.data.groups.find(g => g.id === 'run').chat;
    const msgId = runChat[runChat.length - 1].id;

    // React toggle
    const reactOn = await invokeApp(app, {
      method: 'POST',
      url: `/api/groups/run/messages/${msgId}/react`,
      token: 'tok-lena',
      body: { emoji: '👍' }
    });
    assert.equal(reactOn.status, 200);
    assert.deepEqual(reactOn.data.groups.find(g => g.id === 'run').chat.find(m => m.id === msgId).reactions['👍'], ['lena']);

    // Author can edit; non-author cannot
    const badEdit = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/groups/run/messages/${msgId}`,
      token: 'tok-lena',
      body: { text: 'Hacked' }
    });
    assert.equal(badEdit.status, 403);

    const goodEdit = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/groups/run/messages/${msgId}`,
      token: 'tok-me',
      body: { text: 'Bringing bananas and water!' }
    });
    assert.equal(goodEdit.status, 200);
    const editedMsg = goodEdit.data.groups.find(g => g.id === 'run').chat.find(m => m.id === msgId);
    assert.equal(editedMsg.text, 'Bringing bananas and water!');
    assert.ok(editedMsg.editedAt);

    // Host pins message; non-host cannot
    const badPin = await invokeApp(app, { method: 'POST', url: `/api/groups/run/messages/${msgId}/pin`, token: 'tok-me' });
    assert.equal(badPin.status, 403);

    const goodPin = await invokeApp(app, { method: 'POST', url: `/api/groups/run/messages/${msgId}/pin`, token: 'tok-lena' });
    assert.equal(goodPin.status, 200);
    assert.equal(goodPin.data.groups.find(g => g.id === 'run').pinnedMessageId, msgId);

    // Deleting pinned message removes it and clears pinnedMessageId
    const delMsg = await invokeApp(app, { method: 'DELETE', url: `/api/groups/run/messages/${msgId}`, token: 'tok-me' });
    assert.equal(delMsg.status, 200);
    const runAfterDel = delMsg.data.groups.find(g => g.id === 'run');
    assert.equal(runAfterDel.pinnedMessageId, null);
    assert.equal(runAfterDel.chat.some(m => m.id === msgId), false);

    // 5. 1-to-1 Direct Messages between friends/groupmates, read receipts & stranger/block protection
    const dmRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/dms/kofi',
      token: 'tok-me',
      body: { text: 'Coffee after Tuesday run?' }
    });
    assert.equal(dmRes.status, 201);
    assert.equal(dmRes.data.dms.kofi.messages.length, 1);

    const kofiState = await invokeApp(app, { url: '/api/state', token: 'tok-kofi' });
    assert.equal(kofiState.data.dms.me.unread, 1);

    const readRes = await invokeApp(app, { method: 'POST', url: '/api/dms/me/read', token: 'tok-kofi' });
    assert.equal(readRes.status, 200);
    assert.equal(readRes.data.dms.me.unread, 0);

    // Stranger (claire in London, not friend & no shared group) cannot be DMed
    const strangerDm = await invokeApp(app, {
      method: 'POST',
      url: '/api/dms/claire',
      token: 'tok-me',
      body: { text: 'Hi stranger' }
    });
    assert.equal(strangerDm.status, 403);

    // 6. PWA manifest & icon served with proper MIME types
    const manifestRes = await invokeApp(app, { url: '/manifest.webmanifest' });
    assert.equal(manifestRes.status, 200);
    assert.match(manifestRes.headers['Content-Type'], /application\/manifest\+json/);

    const iconRes = await invokeApp(app, { url: '/icon.svg' });
    assert.equal(iconRes.status, 200);
    assert.match(iconRes.headers['Content-Type'], /image\/svg\+xml/);
  } finally {
    app.closeSse();
    await db.close();
  }
});

test('avatars: uploads go to Supabase Storage, DB stores only the CDN URL, old objects are cleaned up, and failures fall back safely', async () => {
  const db = await createTestDb();
  const tokens = await linkSeededUsers(db);
  const calls = [];
  let failUploads = false;
  const avatarStore = createAvatarStore({
    env: { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service-key' },
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method });
      if (init.method === 'POST' && failUploads) return { ok: false, status: 503 };
      return { ok: true, status: 200 };
    }
  });
  const app = createApp(db, { verifyAccessToken: createTestVerifier(tokens), avatarStore });
  const dataUrl = `data:image/png;base64,${'A'.repeat(48)}`;
  try {
    const up = await invokeApp(app, { method: 'PATCH', url: '/api/me', token: 'tok-me', body: { avatarUrl: dataUrl } });
    assert.equal(up.status, 200);
    const cdnUrl = up.data.me.avatarUrl;
    assert.ok(cdnUrl.startsWith('https://proj.supabase.co/storage/v1/object/public/avatars/me/'));
    const stored = await db.one("SELECT avatar_url FROM public.users WHERE id = 'me'");
    assert.equal(stored.avatar_url, cdnUrl);
    assert.equal(stored.avatar_url.startsWith('data:'), false);
    assert.equal(calls.filter(c => c.method === 'POST').length, 1);

    // Re-saving the profile with the unchanged CDN URL neither uploads nor deletes anything
    const resave = await invokeApp(app, { method: 'PATCH', url: '/api/me', token: 'tok-me', body: { avatarUrl: cdnUrl, intro: 'Hi' } });
    assert.equal(resave.status, 200);
    assert.equal(calls.length, 1);

    // Replacing the photo uploads the new image and deletes the previous object
    const replaced = await invokeApp(app, { method: 'PATCH', url: '/api/me', token: 'tok-me', body: { avatarUrl: dataUrl } });
    assert.notEqual(replaced.data.me.avatarUrl, cdnUrl);
    assert.deepEqual(calls.slice(1).map(c => c.method), ['POST', 'DELETE']);

    // Removing the photo deletes the stored object
    const cleared = await invokeApp(app, { method: 'PATCH', url: '/api/me', token: 'tok-me', body: { avatarUrl: '' } });
    assert.equal(cleared.data.me.avatarUrl, '');
    assert.equal(calls.at(-1).method, 'DELETE');

    // Storage outage falls back to the validated data URL instead of failing the profile save
    failUploads = true;
    const fallback = await invokeApp(app, { method: 'PATCH', url: '/api/me', token: 'tok-me', body: { avatarUrl: dataUrl } });
    assert.equal(fallback.status, 200);
    assert.equal(fallback.data.me.avatarUrl, dataUrl);

    // External https avatars are accepted as-is and never uploaded
    failUploads = false;
    const before = calls.length;
    const external = await invokeApp(app, { method: 'PATCH', url: '/api/me', token: 'tok-me', body: { avatarUrl: 'https://cdn.example.com/me.png' } });
    assert.equal(external.data.me.avatarUrl, 'https://cdn.example.com/me.png');
    assert.equal(calls.length, before);
  } finally {
    app.closeSse();
    await db.close();
  }
});

test('DELETE /api/me deletes account, transfers co-hosted groups, removes solo groups and Storage avatar', async () => {
  const db = await createTestDb();
  const tokens = await linkSeededUsers(db);
  const removedUrls = [];
  const avatarStore = createAvatarStore({
    env: { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service-key' },
    fetchImpl: async (url, init) => {
      if (init.method === 'DELETE') removedUrls.push(url);
      return { ok: true, status: 200 };
    }
  });
  const app = createApp(db, { verifyAccessToken: createTestVerifier(tokens), avatarStore });
  try {
    // 1. Unauthenticated DELETE /api/me returns 401
    const unauth = await invokeApp(app, { method: 'DELETE', url: '/api/me' });
    assert.equal(unauth.status, 401);

    // 2. Give 'lena' a Storage avatar, keep 'run' co-hosted by 'me', and create one solo-hosted group
    const dataUrl = 'data:image/png;base64,' + Buffer.from('test-png-data-for-delete').toString('base64');
    await invokeApp(app, { method: 'PATCH', url: '/api/me', token: 'tok-lena', body: { avatarUrl: dataUrl } });
    const cohostRes = await invokeApp(app, {
      method: 'PATCH',
      url: '/api/groups/run',
      token: 'tok-lena',
      body: { coHost: 'me' }
    });
    assert.equal(cohostRes.status, 200);
    const soloRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/groups',
      token: 'tok-lena',
      body: {
        name: 'Lena Solo Group',
        cat: 'running',
        date: '2026-12-06',
        time: '10:00',
        place: 'Neckarwiese',
        area: 'Neuenheim',
        lat: 49.416,
        lng: 8.695
      }
    });
    assert.equal(soloRes.status, 201);
    const soloId = soloRes.data.id;

    // 3. Delete account
    const delRes = await invokeApp(app, { method: 'DELETE', url: '/api/me', token: 'tok-lena' });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.deleted, true);

    assert.equal(removedUrls.length, 1);
    assert.equal(await db.one("SELECT id FROM public.users WHERE id = 'lena'"), null);
    assert.equal(await db.one('SELECT id FROM public.groups WHERE id = $1', [soloId]), null);

    const cohosted = await db.one("SELECT host, co_host FROM public.groups WHERE id = 'run'");
    assert.equal(cohosted.host, 'me');
    assert.equal(cohosted.co_host, null);
  } finally {
    app.closeSse();
    await db.close();
  }
});
