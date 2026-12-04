import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COUNTRIES,
  CURRENCIES,
  TIMEZONES,
  countryCodeFor,
  currencyForCountry,
  formatMoney,
  normalizeCountryName,
  normalizeCurrency,
  normalizeTimezone
} from '../public/countries.js';
import {
  getMondayTs,
  isDatePaused,
  isInRatingWindow,
  isNearMeetup,
  lastSessionDate,
  nextDay,
  nextSessionDate,
  pad,
  ymd
} from '../public/schedule.js';
import {
  AuthError,
  createAuthVerifier,
  createSseTicketStore,
  extractBearerToken,
  getAuthConfig,
  normalizeDomain
} from '../src/auth.js';
import {
  buildPoolConfig,
  computeDistanceKm,
  computeSuggestion,
  generateCalendarToken,
  generateInviteToken,
  initDb,
  provisionUserFromAuth0,
  sanitizeAvatarUrl,
  shouldSeedDemoData,
  wrapClient
} from '../src/db.js';
import { generateIcs, generateUserCalendarIcs } from '../src/ics.js';
import { createTestDb } from './helpers.js';

test('countries: ISO lookup, normalization, currencies, money formatting, and timezones', () => {
  assert.ok(COUNTRIES.length >= 190);
  assert.ok(CURRENCIES.length >= 25);
  assert.ok(TIMEZONES.includes('Europe/Berlin'));

  assert.equal(countryCodeFor('Germany'), 'de');
  assert.equal(countryCodeFor('JP'), 'jp');
  assert.equal(countryCodeFor('russia'), 'ru');
  assert.equal(countryCodeFor('Unknownland'), '');
  assert.equal(countryCodeFor(''), '');

  assert.equal(normalizeCountryName('ru'), 'Russia');
  assert.equal(normalizeCountryName('united kingdom'), 'United Kingdom');
  assert.equal(normalizeCountryName('Custom Region'), 'Custom Region');
  assert.equal(normalizeCountryName('   ', 'France'), 'France');

  assert.equal(currencyForCountry('Germany'), 'EUR');
  assert.equal(currencyForCountry('JP'), 'JPY');
  assert.equal(currencyForCountry('United Kingdom'), 'GBP');
  assert.equal(currencyForCountry('Russia'), 'RUB');
  assert.equal(currencyForCountry('Unknown'), 'EUR');

  assert.equal(normalizeCurrency('usd'), 'USD');
  assert.equal(normalizeCurrency('INVALID', 'GBP'), 'GBP');

  assert.equal(formatMoney(0, 'EUR'), 'Free');
  assert.equal(formatMoney(5, 'EUR'), '€5');
  assert.equal(formatMoney(500, 'JPY'), '¥500');
  assert.equal(formatMoney(20, 'AED'), 'AED 20');

  assert.equal(normalizeTimezone('Asia/Tokyo'), 'Asia/Tokyo');
  assert.equal(normalizeTimezone('Not/A_Zone', 'UTC'), 'UTC');
  assert.equal(normalizeTimezone('', 'Europe/London'), 'Europe/London');
});

test('schedule: pad, ymd, nextDay, pause checks, one-off sessions, isNearMeetup, and Monday alignment', () => {
  assert.equal(pad(3), '03');
  assert.equal(pad(12), '12');

  const wed = new Date('2026-11-25T14:00:00');
  assert.equal(ymd(wed), '2026-11-25');
  // Same day later time stays today; earlier time rolls +7 days
  assert.equal(nextDay(3, '18:00', wed), '2026-11-25');
  assert.equal(nextDay(3, '10:00', wed), '2026-12-02');

  assert.equal(isDatePaused(null, wed), false);
  assert.equal(isDatePaused('2026-11-25', wed), true);
  assert.equal(isDatePaused('2026-11-24', wed), false);

  // One-off future vs past meetup
  const oneOff = { date: '2026-12-01', time: '18:00', duration: 60, weekly: false, pausedUntil: null };
  const before = new Date('2026-12-01T17:00:00').getTime();
  const after = new Date('2026-12-01T20:00:00').getTime();
  assert.equal(ymd(nextSessionDate(oneOff, before)), '2026-12-01');
  assert.equal(lastSessionDate(oneOff, before), null);
  assert.equal(isInRatingWindow(oneOff, before), false);
  assert.equal(ymd(lastSessionDate(oneOff, after)), '2026-12-01');
  assert.equal(isInRatingWindow(oneOff, after), true);

  // Near meetup window [-2h, +3h]
  assert.equal(isNearMeetup(oneOff, new Date('2026-12-01T15:30:00').getTime()), false);
  assert.equal(isNearMeetup(oneOff, new Date('2026-12-01T16:30:00').getTime()), true);
  assert.equal(isNearMeetup(oneOff, new Date('2026-12-01T20:30:00').getTime()), true);
  assert.equal(isNearMeetup(oneOff, new Date('2026-12-01T21:30:00').getTime()), false);

  // Sunday aligns back to previous Monday 00:00
  const sun = new Date('2026-11-29T15:30:00').getTime();
  assert.equal(ymd(new Date(getMondayTs(sun))), '2026-11-23');
});

test('auth: domain normalization, config, bearer extraction, SSE ticket lifecycle, and verifier edge cases', async () => {
  assert.equal(normalizeDomain('https://myapp.eu.auth0.com/'), 'myapp.eu.auth0.com');
  assert.equal(normalizeDomain('your-tenant.auth0.com'), '');
  assert.equal(normalizeDomain('not a host!'), '');
  assert.equal(normalizeDomain(null), '');

  const uncfg = getAuthConfig({ AUTH0_DOMAIN: 'your-tenant.auth0.com', AUTH0_CLIENT_ID: 'your-spa-client-id' });
  assert.equal(uncfg.configured, false);

  const cfg = getAuthConfig({ AUTH0_DOMAIN: 'acme.us.auth0.com', AUTH0_CLIENT_ID: 'abc123', AUTH0_AUDIENCE: 'https://api.acme' });
  assert.equal(cfg.configured, true);
  assert.equal(cfg.audience, 'https://api.acme');

  assert.equal(extractBearerToken({ headers: { authorization: 'Bearer tok_123' } }), 'tok_123');
  assert.equal(extractBearerToken({ headers: { authorization: 'Basic abc' } }), null);
  assert.equal(extractBearerToken({ headers: {} }), null);

  // SSE ticket store: single-use, TTL expiration, and max capacity eviction
  let now = 1000;
  const store = createSseTicketStore({ ttlMs: 5000, maxTickets: 2, now: () => now });
  const t1 = store.issue('u1');
  const t2 = store.issue('u2');
  const t3 = store.issue('u3'); // evicts t1
  assert.equal(store.consume(t1), null);
  assert.equal(store.consume(t2), 'u2');
  assert.equal(store.consume(t2), null); // single-use
  now += 6000;
  assert.equal(store.consume(t3), null); // expired

  // Auth verifier error branches & cache eviction
  const unconfiguredVerifier = createAuthVerifier({ config: { configured: false, domain: '', clientId: '' } });
  await assert.rejects(() => unconfiguredVerifier.verifyAccessToken(''), err => err instanceof AuthError && err.status === 401);
  await assert.rejects(() => unconfiguredVerifier.verifyAccessToken('tok'), err => err instanceof AuthError && err.status === 503);

  let mode = 'ok';
  let vNow = 1000;
  const verifier = createAuthVerifier({
    config: cfg,
    cacheTtlMs: 1000,
    maxCacheSize: 1,
    now: () => vNow,
    fetchImpl: async () => {
      if (mode === 'net') throw new Error('ECONNRESET');
      if (mode === '500') return { ok: false, status: 500, json: async () => ({}) };
      if (mode === 'badjson') return { ok: true, status: 200, json: async () => { throw new Error('bad'); } };
      if (mode === 'nosub') return { ok: true, status: 200, json: async () => ({ email: 'a@b.com' }) };
      return { ok: true, status: 200, json: async () => ({ sub: 'auth0|1', name: 'A', picture: 'https://img.test/a.png' }) };
    }
  });
  const okClaims = await verifier.verifyAccessToken('t1');
  assert.equal(okClaims.picture, 'https://img.test/a.png');
  vNow += 2000; // expire t1
  mode = 'net';
  await assert.rejects(() => verifier.verifyAccessToken('t1'), err => err.code === 'auth_unavailable');
  mode = '500';
  await assert.rejects(() => verifier.verifyAccessToken('t2'), err => err.code === 'auth_upstream_error');
  mode = 'badjson';
  await assert.rejects(() => verifier.verifyAccessToken('t3'), err => err.code === 'auth_invalid_response');
  mode = 'nosub';
  await assert.rejects(() => verifier.verifyAccessToken('t4'), err => err.code === 'invalid_claims');
  verifier.clearCache();
});

test('db helpers: avatar sanitization, distance, suggestions, tokens, and Auth0 provisioning', async () => {
  assert.equal(sanitizeAvatarUrl(''), '');
  assert.equal(sanitizeAvatarUrl('https://cdn.example.com/u/1.jpg'), 'https://cdn.example.com/u/1.jpg');
  assert.equal(sanitizeAvatarUrl('data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD='), 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD=');
  assert.equal(sanitizeAvatarUrl('http://insecure.example.com/a.jpg'), null);
  assert.equal(sanitizeAvatarUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeAvatarUrl('data:image/svg+xml;base64,PHN2Zz4='), null);
  assert.equal(sanitizeAvatarUrl('https://example.com/"onclick=alert(1)'), null);
  assert.equal(sanitizeAvatarUrl(123), null);

  assert.ok(generateCalendarToken().length >= 24);
  assert.ok(generateInviteToken().length >= 16);

  // Pool config SSL & Supavisor URL normalization
  const supaCfg = buildPoolConfig('postgresql://postgres.ref:pw@aws-0-eu-central-1.pooler.supabase.com:6543/postgres?sslmode=require', {}, {});
  assert.deepEqual(supaCfg.ssl, { rejectUnauthorized: false });
  assert.equal(supaCfg.connectionString.includes('sslmode='), false);

  const localCfg = buildPoolConfig('postgres://common:pw@localhost:5432/common', {}, {});
  assert.equal(localCfg.ssl, false);

  const strictCfg = buildPoolConfig('postgres://u:p@db.example.com:5432/app?sslmode=verify-full', {}, {});
  assert.deepEqual(strictCfg.ssl, { rejectUnauthorized: true });

  const disabledCfg = buildPoolConfig('postgresql://postgres.ref:pw@aws-0-eu-central-1.pooler.supabase.com:6543/postgres', {}, { PGSSLMODE: 'disable' });
  assert.equal(disabledCfg.ssl, false);

  // Demo seeding is opt-in only (disabled by default in production and local Supabase runs)
  assert.equal(shouldSeedDemoData({}), false);
  assert.equal(shouldSeedDemoData({ NODE_ENV: 'production' }), false);
  assert.equal(shouldSeedDemoData({ SEED_DEMO_DATA: 'false' }), false);
  assert.equal(shouldSeedDemoData({ SEED_DEMO_DATA: 'true' }), true);
  assert.equal(shouldSeedDemoData({ SEED_DEMO_DATA: '1' }), true);

  // Default initDb without SEED_DEMO_DATA leaves database completely clean (0 fake users/groups)
  const { PGlite } = await import('@electric-sql/pglite');
  const cleanDb = wrapClient(new PGlite());
  try {
    await initDb(cleanDb, { env: {} });
    const counts = await cleanDb.one(
      'SELECT (SELECT count(*)::int FROM public.users) AS u, (SELECT count(*)::int FROM public.groups) AS g'
    );
    assert.equal(counts.u, 0);
    assert.equal(counts.g, 0);
  } finally {
    await cleanDb.close();
  }

  // Distance between Heidelberg Bergheim and Tokyo is ~9,300 km
  const km = computeDistanceKm('Bergheim', 35.6762, 139.6503);
  assert.ok(km > 9000 && km < 9600);
  assert.equal(computeDistanceKm({ homeLat: 55.7558, homeLng: 37.6173 }, 55.7558, 37.6173), 0);

  // Suggestion scoring rewards interest, availability, language, proximity, and friends
  const me = {
    area: 'Neuenheim',
    homeLat: 49.416,
    homeLng: 8.695,
    interests: ['Running'],
    availability: [2],
    languages: ['English']
  };
  const group = {
    name: 'Tuesday Run',
    cat: 'running',
    date: '2026-12-01', // Tuesday
    lat: 49.416,
    lng: 8.695,
    lang: ['English'],
    members: ['kofi']
  };
  const sug = computeSuggestion(group, me, new Set(['kofi']));
  assert.ok(sug.score >= 100);
  assert.equal(sug.matchedInterestCount, 1);

  const db = await createTestDb({ seed: false });
  try {
    await assert.rejects(() => provisionUserFromAuth0(db, {}), /Missing Auth0 sub/);
    const { user, created } = await provisionUserFromAuth0(db, {
      sub: 'auth0|email-only',
      email: 'alex.dev@example.com',
      emailVerified: false,
      picture: 'https://cdn.example.com/p.png'
    });
    assert.equal(created, true);
    assert.equal(user.name, 'alex.dev');
    assert.equal(user.avatarUrl, 'https://cdn.example.com/p.png');

    // Second login with verified email upgrades verified flag
    const again = await provisionUserFromAuth0(db, { sub: 'auth0|email-only', emailVerified: true });
    assert.equal(again.created, false);
    assert.equal(again.user.verified, true);
  } finally {
    await db.close();
  }
});

test('ics: escapes special characters, deduplicates location parts, and handles one-off vs multi-group feeds', () => {
  const g1 = {
    id: 'oneoff',
    name: 'Coffee, Tea; Chat',
    date: '2026-12-10',
    time: '18:00',
    duration: 60,
    weekly: false,
    desc: 'Line 1\nLine 2 \\ backslash',
    place: 'Gorky Park',
    area: 'Moscow',
    city: 'Moscow',
    country: 'Russia',
    currency: 'RUB',
    timezone: 'Europe/Moscow',
    spot: 'Main gate',
    tips: 'Bring gloves',
    cost: 300
  };
  const ics = generateIcs(g1, { nowTs: new Date('2026-12-01T10:00:00Z').getTime() });
  assert.match(ics, /SUMMARY:Coffee\\, Tea\\; Chat/);
  assert.match(ics, /LOCATION:Gorky Park\\, Moscow\\, Russia/);
  assert.equal(ics.includes('Moscow\\, Moscow'), false);
  assert.match(ics, /DTSTART;TZID=Europe\/Moscow:/);
  assert.match(ics, /Cost: RUB 300 per meetup/);
  assert.equal(ics.includes('RRULE:'), false);

  const bundle = generateUserCalendarIcs({ name: 'Ivan' }, [g1], { nowTs: new Date('2026-12-01T10:00:00Z').getTime() });
  assert.match(bundle, /X-WR-CALNAME:Common Meetups \(Ivan\)/);
  assert.match(bundle, /BEGIN:VEVENT/);
});

test('wrapClient: transaction commits, rolls back on error, and always releases pooled clients', async () => {
  const ops = [];
  let released = 0;
  const mockPool = {
    async connect() {
      return {
        async query(sql) {
          ops.push(sql);
          return { rows: [{ ok: true }], rowCount: 1 };
        },
        release() {
          released++;
        }
      };
    }
  };
  const db = wrapClient(mockPool);
  const committed = await db.transaction(async tx => {
    await tx.query('SELECT 1');
    return 'done';
  });
  assert.equal(committed, 'done');
  assert.deepEqual(ops, ['BEGIN', 'SELECT 1', 'COMMIT']);
  assert.equal(released, 1);

  ops.length = 0;
  await assert.rejects(
    () => db.transaction(async tx => {
      await tx.query('INSERT');
      throw new Error('boom');
    }),
    /boom/
  );
  assert.deepEqual(ops, ['BEGIN', 'INSERT', 'ROLLBACK']);
  assert.equal(released, 2);
});
