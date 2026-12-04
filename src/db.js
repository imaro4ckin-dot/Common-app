import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import {
  AREAS,
  CATS,
  SEED_FRIENDS,
  SEED_GROUPS,
  SEED_PEOPLE,
  nextDay,
  ymd
} from './data.js';
import {
  getMondayTs,
  isInRatingWindow,
  lastSessionDate,
  nextSessionDate
} from '../public/schedule.js';

const { Pool } = pg;
const __dirname = dirname(fileURLToPath(import.meta.url));
export const INIT_SQL_PATH = resolve(__dirname, '../supabase/migrations/20261129000000_init_common.sql');

function toNum(v) {
  return v === null || v === undefined ? null : Number(v);
}

export function parseJsonArray(val, fallback = []) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : fallback;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function groupBy(rows, key) {
  const map = new Map();
  for (const row of rows) {
    const k = row[key];
    let list = map.get(k);
    if (!list) {
      list = [];
      map.set(k, list);
    }
    list.push(row);
  }
  return map;
}

export function generateCalendarToken() {
  return randomBytes(24).toString('base64url');
}

export function generateInviteToken() {
  return randomBytes(16).toString('base64url');
}

export function sanitizeAvatarUrl(raw) {
  if (typeof raw !== 'string') return null;
  const val = raw.trim();
  if (!val) return '';
  if (/^https:\/\/[^\s"'<>]{4,500}$/i.test(val)) return val;
  if (/^data:image\/(jpeg|png|webp);base64,[a-z0-9+/=]{16,65000}$/i.test(val)) return val;
  return null;
}

export function wrapClient(rawClient) {
  const wrapper = {
    async query(sql, params = []) {
      const res = await rawClient.query(sql, params);
      return { rows: res.rows || [], rowCount: res.rowCount ?? res.rows?.length ?? 0 };
    },
    async one(sql, params = []) {
      const res = await rawClient.query(sql, params);
      return res.rows?.[0] || null;
    },
    async all(sql, params = []) {
      const res = await rawClient.query(sql, params);
      return res.rows || [];
    },
    async exec(sql) {
      if (typeof rawClient.exec === 'function') {
        await rawClient.exec(sql);
      } else {
        await rawClient.query(sql);
      }
    },
    async transaction(fn) {
      if (typeof rawClient.connect === 'function') {
        const client = await rawClient.connect();
        try {
          await client.query('BEGIN');
          const result = await fn(wrapClient(client));
          await client.query('COMMIT');
          return result;
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      }
      if (typeof rawClient.transaction === 'function') {
        return rawClient.transaction(tx => fn(wrapClient(tx)));
      }
      return fn(wrapper);
    },
    async close() {
      if (typeof rawClient.end === 'function') await rawClient.end();
      else if (typeof rawClient.close === 'function') await rawClient.close();
    }
  };
  return wrapper;
}

export function buildPoolConfig(connectionString, opts = {}, env = process.env) {
  let normalizedUrl = connectionString;
  let urlSslMode = '';
  try {
    const parsed = new URL(connectionString);
    urlSslMode = String(parsed.searchParams.get('sslmode') || '').toLowerCase();
    if (urlSslMode && urlSslMode !== 'verify-full' && urlSslMode !== 'disable') {
      parsed.searchParams.delete('sslmode');
      normalizedUrl = parsed.toString();
    }
  } catch {
    // Keep raw connection string if URL parsing fails
  }

  let ssl = opts.ssl;
  if (ssl === undefined) {
    const mode = String(env.PGSSLMODE || urlSslMode || '').toLowerCase();
    if (mode === 'disable') {
      ssl = false;
    } else if (mode === 'verify-full') {
      ssl = { rejectUnauthorized: true };
    } else if (
      mode === 'require' ||
      mode === 'verify-ca' ||
      mode === 'no-verify' ||
      /supabase\.(co|com)/i.test(String(connectionString || ''))
    ) {
      ssl = { rejectUnauthorized: false };
    } else {
      ssl = false;
    }
  }

  return {
    connectionString: normalizedUrl,
    max: Number(opts.max || env.PG_POOL_MAX) || 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    ssl
  };
}

export function shouldSeedDemoData(env = process.env) {
  const raw = String(env.SEED_DEMO_DATA ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1';
}

export async function initDb(db, opts = {}) {
  const initSql = readFileSync(INIT_SQL_PATH, 'utf8');
  await db.exec(initSql);
  await db.exec(
    'ALTER TABLE public.users ADD COLUMN IF NOT EXISTS onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE;'
  );

  const env = opts.env || process.env;
  const seedEnabled = typeof opts.seed === 'boolean' ? opts.seed : shouldSeedDemoData(env);
  const countRow = await db.one('SELECT COUNT(*)::int AS c FROM public.users');
  const count = Number(countRow?.c || 0);
  if (count === 0 && seedEnabled) {
    await seedDatabase(db);
  } else if (count > 0) {
    const missingTokens = await db.all(
      "SELECT id FROM public.users WHERE calendar_token IS NULL OR calendar_token = ''"
    );
    for (const row of missingTokens) {
      await db.query('UPDATE public.users SET calendar_token = $1 WHERE id = $2', [generateCalendarToken(), row.id]);
    }
    const missingInvites = await db.all(
      "SELECT id FROM public.groups WHERE invite_token IS NULL OR invite_token = ''"
    );
    for (const row of missingInvites) {
      await db.query('UPDATE public.groups SET invite_token = $1 WHERE id = $2', [generateInviteToken(), row.id]);
    }
  }
  return db;
}

export async function createDb(connectionStringOrOpts = process.env.DATABASE_URL, maybeOpts = {}) {
  const opts = typeof connectionStringOrOpts === 'object' && connectionStringOrOpts !== null
    ? connectionStringOrOpts
    : maybeOpts;
  const connectionString = typeof connectionStringOrOpts === 'string'
    ? connectionStringOrOpts
    : (opts.connectionString || process.env.DATABASE_URL);
  if (!connectionString) {
    throw new Error(
      'DATABASE_URL is required. Set it to your Supabase Postgres connection string (or local Docker Postgres) in .env.'
    );
  }
  const pool = new Pool(buildPoolConfig(connectionString, opts));
  const db = wrapClient(pool);
  return opts.skipInit ? db : initDb(db, opts);
}

export async function seedDatabase(db) {
  await db.exec(`
    TRUNCATE TABLE
      public.direct_messages,
      public.message_reactions,
      public.reports,
      public.blocked_users,
      public.notifications,
      public.session_attendance,
      public.waitlist,
      public.meetup_ratings,
      public.wishlist,
      public.plan_participants,
      public.messages,
      public.memberships,
      public.friendships,
      public.groups,
      public.users
    RESTART IDENTITY CASCADE;
  `);

  for (const p of SEED_PEOPLE) {
    const [dLat, dLng] = AREAS[p.area] || AREAS.Bergheim;
    await db.query(
      `INSERT INTO public.users (
        id, auth0_sub, calendar_token, name, since, new_here, verified,
        country, city, area, home_lat, home_lng, languages, interests, availability, intro, avatar_url, onboarding_completed
      ) VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14::jsonb, $15, $16, TRUE)`,
      [
        p.id,
        generateCalendarToken(),
        p.name,
        p.since,
        Boolean(p.newHere),
        Boolean(p.verified),
        p.country || 'Germany',
        p.city || 'Heidelberg',
        p.area,
        p.homeLat ?? dLat,
        p.homeLng ?? dLng,
        JSON.stringify(p.languages),
        JSON.stringify(p.interests),
        JSON.stringify(p.availability),
        p.intro || '',
        p.avatarUrl || ''
      ]
    );
  }

  const now = Date.now();
  for (const fid of SEED_FRIENDS) {
    await db.query(
      'INSERT INTO public.friendships (user_id, friend_id, created_at) VALUES ($1, $2, $3)',
      ['me', fid, now]
    );
  }

  for (let idx = 0; idx < SEED_GROUPS.length; idx++) {
    const g = SEED_GROUPS[idx];
    const date = nextDay(g.dow, g.time);
    await db.query(
      `INSERT INTO public.groups (
        id, name, cat, date, time, duration, weekly, "desc", place, area, city, country,
        currency, timezone, spot, tips, icebreaker, lang, lang_level, cost, size,
        host, co_host, friends_only, lat, lng, paused_until, invite_token, pinned_message_id, created_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
        $13, $14, $15, $16, $17, $18::jsonb, $19, $20, $21,
        $22, $23, $24, $25, $26, NULL, $27, NULL, $28
      )`,
      [
        g.id, g.name, g.cat, date, g.time, g.duration, Boolean(g.weekly),
        g.desc, g.place, g.area, g.city || 'Heidelberg', g.country || 'Germany',
        g.currency || 'EUR', g.timezone || 'Europe/Berlin',
        g.spot, g.tips || '', g.icebreaker || '',
        JSON.stringify(g.lang), g.langLevel || 'all', g.cost, g.size,
        g.host, g.coHost || null, Boolean(g.friendsOnly), g.lat, g.lng,
        generateInviteToken(), now + idx
      ]
    );

    const oldestWeek = Array.isArray(g.pastWeeks) && g.pastWeeks.length
      ? Math.max(...g.pastWeeks.map(w => w.weeksAgo))
      : 1;

    for (let mIdx = 0; mIdx < g.members.length; mIdx++) {
      const uid = g.members[mIdx];
      const joinedAt = now - oldestWeek * 7 * 86400000 - (g.members.length - mIdx) * 3600000;
      await db.query(
        'INSERT INTO public.memberships (group_id, user_id, rsvp, joined_at) VALUES ($1, $2, $3, $4)',
        [g.id, uid, g.rsvp[uid] || null, joinedAt]
      );
      if (g.rsvp[uid] || g.welcomeBuddy === uid) {
        await db.query(
          `INSERT INTO public.session_attendance (group_id, user_id, session_date, rsvp, arrived_at, arrival_note, welcome_buddy)
           VALUES ($1, $2, $3, $4, NULL, '', $5)`,
          [g.id, uid, date, g.rsvp[uid] || null, g.welcomeBuddy === uid]
        );
      }
    }

    if (Array.isArray(g.pastWeeks)) {
      for (const pw of g.pastWeeks) {
        const d = new Date(`${date}T${g.time}:00`);
        d.setDate(d.getDate() - pw.weeksAgo * 7);
        const pastDate = ymd(d);
        for (const uid of pw.attendees) {
          await db.query(
            `INSERT INTO public.session_attendance (group_id, user_id, session_date, rsvp, arrived_at, arrival_note, welcome_buddy)
             VALUES ($1, $2, $3, 'going', $4, '', $5)`,
            [g.id, uid, pastDate, d.getTime(), g.welcomeBuddy === uid]
          );
        }
      }
    }

    if (Array.isArray(g.waitlist)) {
      for (let wIdx = 0; wIdx < g.waitlist.length; wIdx++) {
        await db.query(
          'INSERT INTO public.waitlist (group_id, user_id, joined_at) VALUES ($1, $2, $3)',
          [g.id, g.waitlist[wIdx], now + wIdx]
        );
      }
    }

    for (let cIdx = 0; cIdx < g.chat.length; cIdx++) {
      const m = g.chat[cIdx];
      const inserted = await db.one(
        `INSERT INTO public.messages (group_id, user_id, sys, text, plan_what, plan_when, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [
          g.id,
          m.from || null,
          Boolean(m.sys),
          m.text || null,
          m.plan ? m.plan.what : null,
          m.plan ? m.plan.when : null,
          now + cIdx
        ]
      );
      if (m.plan && Array.isArray(m.ins)) {
        for (const uid of m.ins) {
          await db.query(
            'INSERT INTO public.plan_participants (message_id, user_id) VALUES ($1, $2)',
            [toNum(inserted.id), uid]
          );
        }
      }
    }
  }
}

function mapUserRow(row, { includePrivate = false } = {}) {
  if (!row) return null;
  const [dLat, dLng] = AREAS[row.area] || AREAS.Bergheim;
  const base = {
    id: row.id,
    name: row.name,
    since: row.since,
    newHere: Boolean(row.new_here),
    verified: Boolean(row.verified),
    country: row.country || 'Germany',
    city: row.city || 'Heidelberg',
    area: row.area,
    languages: parseJsonArray(row.languages, ['English']),
    interests: parseJsonArray(row.interests, []),
    availability: parseJsonArray(row.availability, []),
    intro: row.intro,
    avatarUrl: row.avatar_url || ''
  };
  if (includePrivate) {
    base.homeLat = Number.isFinite(Number(row.home_lat)) ? Number(row.home_lat) : dLat;
    base.homeLng = Number.isFinite(Number(row.home_lng)) ? Number(row.home_lng) : dLng;
    base.calendarToken = row.calendar_token || null;
    base.onboardingCompleted = Boolean(row.onboarding_completed);
  }
  return base;
}

export async function getUser(db, userId) {
  if (!userId) return null;
  const row = await db.one('SELECT * FROM public.users WHERE id = $1', [userId]);
  return mapUserRow(row, { includePrivate: true });
}

export async function getUserByCalendarToken(db, token) {
  if (typeof token !== 'string' || token.length < 16) return null;
  const row = await db.one('SELECT * FROM public.users WHERE calendar_token = $1', [token]);
  return mapUserRow(row, { includePrivate: true });
}

export async function rotateCalendarToken(db, userId) {
  const token = generateCalendarToken();
  await db.query('UPDATE public.users SET calendar_token = $1 WHERE id = $2', [token, userId]);
  return token;
}

export async function provisionUserFromAuth0(db, claims) {
  const sub = String(claims?.sub || '').trim();
  if (!sub) throw new Error('Missing Auth0 sub claim');

  const existing = await db.one('SELECT * FROM public.users WHERE auth0_sub = $1', [sub]);
  const auth0Pic = sanitizeAvatarUrl(claims?.picture || '') || '';
  if (existing) {
    let changed = false;
    let calToken = existing.calendar_token;
    let verified = Boolean(existing.verified);
    let avatarUrl = existing.avatar_url || '';
    if (!calToken) {
      calToken = generateCalendarToken();
      changed = true;
    }
    if (claims.emailVerified && !verified) {
      verified = true;
      changed = true;
    }
    if (!avatarUrl && auth0Pic) {
      avatarUrl = auth0Pic;
      changed = true;
    }
    if (changed) {
      await db.query(
        'UPDATE public.users SET calendar_token = $1, verified = $2, avatar_url = $3 WHERE id = $4',
        [calToken, verified, avatarUrl, existing.id]
      );
      return { user: await getUser(db, existing.id), created: false };
    }
    return { user: mapUserRow(existing, { includePrivate: true }), created: false };
  }

  const rawName = (claims.name && !claims.name.includes('@') ? claims.name : '')
    || claims.nickname
    || (claims.email ? claims.email.split('@')[0] : '')
    || 'Newcomer';
  const name = String(rawName).trim().slice(0, 40) || 'Newcomer';
  const id = 'u' + randomBytes(8).toString('hex');
  const calToken = generateCalendarToken();
  const [dLat, dLng] = AREAS.Bergheim;

  try {
    await db.query(
      `INSERT INTO public.users (
        id, auth0_sub, calendar_token, name, since, new_here, verified,
        city, area, home_lat, home_lng, languages, interests, availability, intro, avatar_url
      ) VALUES ($1, $2, $3, $4, 'Just arrived', TRUE, $5, 'Heidelberg', 'Bergheim', $6, $7, '["English"]'::jsonb, '[]'::jsonb, '[]'::jsonb, '', $8)`,
      [id, sub, calToken, name, Boolean(claims.emailVerified), dLat, dLng, auth0Pic]
    );
    return { user: await getUser(db, id), created: true };
  } catch (err) {
    const race = await db.one('SELECT * FROM public.users WHERE auth0_sub = $1', [sub]);
    if (race) return { user: mapUserRow(race, { includePrivate: true }), created: false };
    throw err;
  }
}

export async function createNotification(db, { userId, type, groupId = null, title, body, link = '' }) {
  await db.query(
    `INSERT INTO public.notifications (user_id, type, group_id, title, body, link, read, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7)`,
    [userId, type, groupId, title, body, link, Date.now()]
  );
}

export function computeDistanceKm(userOrArea, gLat, gLng) {
  let uLat;
  let uLng;
  if (typeof userOrArea === 'string') {
    [uLat, uLng] = AREAS[userOrArea] || AREAS.Bergheim;
  } else if (userOrArea && Number.isFinite(userOrArea.homeLat) && Number.isFinite(userOrArea.homeLng)) {
    uLat = userOrArea.homeLat;
    uLng = userOrArea.homeLng;
  } else {
    [uLat, uLng] = AREAS[userOrArea?.area] || AREAS.Bergheim;
  }

  const R = 6371;
  const dLat = (gLat - uLat) * Math.PI / 180;
  const dLng = (gLng - uLng) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(uLat * Math.PI / 180) * Math.cos(gLat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function computeSuggestion(group, me, friendIds) {
  const reasons = [];
  let score = 0;

  const catLabel = CATS[group.cat]?.label || group.cat;
  const matchedInterestCount = me.interests.filter(
    i => i.toLowerCase() === catLabel.toLowerCase() || group.name.toLowerCase().includes(i.toLowerCase())
  ).length;
  if (matchedInterestCount > 0) {
    score += 40;
    reasons.push(`Matches ${catLabel}`);
  }

  const dow = new Date(group.date + 'T12:00:00').getDay();
  if (me.availability.includes(dow)) {
    score += 25;
    const dayName = new Date(group.date + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short' });
    reasons.push(`Fits your ${dayName} availability`);
  }

  const langMatch = group.lang.some(l => me.languages.includes(l));
  if (langMatch) {
    score += 15;
  } else {
    score -= 20;
  }

  const dist = computeDistanceKm(me, group.lat, group.lng);
  if (dist <= 1.2) {
    score += 20;
    reasons.push(`${dist.toFixed(1)} km from ${me.area}`);
  } else if (dist <= 2.5) {
    score += 10;
  }

  const friendsInGroup = group.members.filter(id => friendIds.has(id));
  if (friendsInGroup.length > 0) {
    score += 25;
    reasons.push(`${friendsInGroup.length} familiar ${friendsInGroup.length === 1 ? 'face' : 'faces'}`);
  }

  return { score, reasons: reasons.slice(0, 2), matchedInterestCount };
}

export async function getFullState(db, currentUserId, nowTs = Date.now()) {
  const [
    peopleRows,
    blockedRows,
    blockedByRows,
    allFriendRows,
    groupRows,
    memberRows,
    attRows,
    msgRows,
    reactionRows,
    planRows,
    waitlistRows,
    ratingRows,
    allWishRows,
    notifRows,
    dmRows
  ] = await Promise.all([
    db.all('SELECT * FROM public.users'),
    db.all('SELECT blocked_id FROM public.blocked_users WHERE user_id = $1', [currentUserId]),
    db.all('SELECT user_id FROM public.blocked_users WHERE blocked_id = $1', [currentUserId]),
    db.all('SELECT user_id, friend_id FROM public.friendships'),
    db.all('SELECT * FROM public.groups ORDER BY created_at DESC'),
    db.all('SELECT group_id, user_id, joined_at FROM public.memberships ORDER BY joined_at ASC'),
    db.all('SELECT * FROM public.session_attendance'),
    db.all('SELECT * FROM public.messages ORDER BY id ASC'),
    db.all('SELECT message_id, user_id, emoji FROM public.message_reactions'),
    db.all('SELECT message_id, user_id FROM public.plan_participants'),
    db.all('SELECT group_id, user_id, joined_at FROM public.waitlist ORDER BY joined_at ASC'),
    db.all('SELECT group_id, user_id, week_ts, rating FROM public.meetup_ratings'),
    db.all('SELECT user_id, cat, area FROM public.wishlist'),
    db.all('SELECT * FROM public.notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30', [currentUserId]),
    db.all(
      `SELECT id, sender_id, recipient_id, text, created_at, read_at
       FROM public.direct_messages
       WHERE sender_id = $1 OR recipient_id = $1
       ORDER BY id ASC`,
      [currentUserId]
    )
  ]);

  const people = {};
  let meRow = null;
  for (const r of peopleRows) {
    people[r.id] = mapUserRow(r, { includePrivate: false });
    if (r.id === currentUserId) meRow = r;
  }

  const me = mapUserRow(meRow, { includePrivate: true });
  if (!me) throw new Error('User not found');

  const blocked = blockedRows.map(r => r.blocked_id);
  const blockedSet = new Set(blocked);
  const blockedBySet = new Set(blockedByRows.map(r => r.user_id));

  const friendsOf = {};
  for (const { user_id, friend_id } of allFriendRows) {
    if (!friendsOf[user_id]) friendsOf[user_id] = new Set();
    friendsOf[user_id].add(friend_id);
  }
  const friendSet = friendsOf[currentUserId] || new Set();
  const friends = [...friendSet];

  const dms = {};
  for (const dm of dmRows) {
    const peerId = dm.sender_id === me.id ? dm.recipient_id : dm.sender_id;
    if (blockedSet.has(peerId) || blockedBySet.has(peerId)) continue;
    if (!dms[peerId]) dms[peerId] = { messages: [], unread: 0 };
    dms[peerId].messages.push({
      id: toNum(dm.id),
      from: dm.sender_id,
      to: dm.recipient_id,
      text: dm.text,
      ts: toNum(dm.created_at),
      readAt: toNum(dm.read_at)
    });
    if (dm.recipient_id === me.id && !dm.read_at) {
      dms[peerId].unread++;
    }
  }

  const reactionsByMsg = new Map();
  for (const r of reactionRows) {
    if (blockedSet.has(r.user_id)) continue;
    const mid = toNum(r.message_id);
    if (!reactionsByMsg.has(mid)) reactionsByMsg.set(mid, {});
    const map = reactionsByMsg.get(mid);
    if (!map[r.emoji]) map[r.emoji] = [];
    map[r.emoji].push(r.user_id);
  }

  const myAttendedSessions = new Set();
  const userAttendedSessions = {};
  for (const a of attRows) {
    if (a.rsvp === 'going' || a.arrived_at) {
      const key = `${a.group_id}:${a.session_date}`;
      if (a.user_id === me.id) {
        myAttendedSessions.add(key);
      } else {
        if (!userAttendedSessions[a.user_id]) userAttendedSessions[a.user_id] = new Set();
        userAttendedSessions[a.user_id].add(key);
      }
    }
  }
  me.meetupsAttended = myAttendedSessions.size;

  for (const p of Object.values(people)) {
    const theirFriends = friendsOf[p.id] || new Set();
    let mutual = 0;
    for (const fid of friendSet) {
      if (theirFriends.has(fid)) mutual++;
    }
    p.mutualFriendCount = mutual;

    const theirSess = userAttendedSessions[p.id] || new Set();
    let metCount = 0;
    for (const sk of theirSess) {
      if (myAttendedSessions.has(sk)) metCount++;
    }
    p.metCount = metCount;
  }

  const wishCounts = {};
  const wishRows = [];
  for (const w of allWishRows) {
    wishCounts[w.cat] = (wishCounts[w.cat] || 0) + 1;
    if (w.user_id === currentUserId) wishRows.push({ cat: w.cat, area: w.area });
  }

  const planMap = new Map();
  for (const p of planRows) {
    const mid = toNum(p.message_id);
    if (!planMap.has(mid)) planMap.set(mid, []);
    planMap.get(mid).push(p.user_id);
  }

  const membersByGroup = groupBy(memberRows, 'group_id');
  const attByGroup = groupBy(attRows, 'group_id');
  const msgsByGroup = groupBy(msgRows, 'group_id');
  const waitlistByGroup = groupBy(waitlistRows, 'group_id');
  const ratingsByGroup = groupBy(ratingRows, 'group_id');

  const dynamicReminders = [];

  const groups = groupRows.map(g => {
    const gMembers = membersByGroup.get(g.id) || [];
    const members = gMembers.map(m => m.user_id);

    const parsedBase = {
      id: g.id,
      name: g.name,
      cat: g.cat,
      date: g.date,
      time: g.time,
      duration: Number(g.duration),
      weekly: Boolean(g.weekly),
      desc: g.desc,
      place: g.place,
      area: g.area,
      city: g.city || 'Heidelberg',
      country: g.country || 'Germany',
      currency: g.currency || 'EUR',
      timezone: g.timezone || 'Europe/Berlin',
      spot: g.spot,
      tips: g.tips || '',
      icebreaker: g.icebreaker || '',
      lang: parseJsonArray(g.lang, ['English']),
      langLevel: g.lang_level || 'all',
      cost: Number(g.cost),
      size: Number(g.size),
      host: g.host,
      coHost: g.co_host || null,
      friendsOnly: Boolean(g.friends_only),
      lat: Number(g.lat),
      lng: Number(g.lng),
      pausedUntil: g.paused_until || null,
      pinnedMessageId: toNum(g.pinned_message_id)
    };

    const nextSess = nextSessionDate(parsedBase, nowTs, false);
    const currentSessionDate = ymd(nextSess);
    const lastSess = lastSessionDate(parsedBase, nowTs);
    const lastSessionYmd = lastSess ? ymd(lastSess) : null;

    const gAtt = attByGroup.get(g.id) || [];
    const curAtt = gAtt.filter(a => a.session_date === currentSessionDate);

    const rsvp = {};
    const arrived = {};
    const arrivalNotes = {};
    const welcomeBuddies = [];
    for (const a of curAtt) {
      if (a.rsvp) rsvp[a.user_id] = a.rsvp;
      if (a.arrived_at) arrived[a.user_id] = toNum(a.arrived_at);
      if (a.arrival_note) arrivalNotes[a.user_id] = a.arrival_note;
      if (a.welcome_buddy) welcomeBuddies.push(a.user_id);
    }

    const joinedAt = {};
    for (const m of gMembers) joinedAt[m.user_id] = toNum(m.joined_at);

    const lastSessionAttendees = lastSessionYmd
      ? gAtt
          .filter(a => a.session_date === lastSessionYmd && (a.rsvp === 'going' || a.arrived_at))
          .map(a => a.user_id)
      : [];

    const ratingRefTs = lastSess ? lastSess.getTime() + parsedBase.duration * 60000 : nowTs;
    const ratingWeekTs = getMondayTs(ratingRefTs);
    const myRatingRow = (ratingsByGroup.get(g.id) || []).find(
      r => r.user_id === currentUserId && toNum(r.week_ts) === ratingWeekTs
    );

    const chat = (msgsByGroup.get(g.id) || [])
      .filter(m => !m.user_id || !blockedSet.has(m.user_id))
      .map(m => {
        const mid = toNum(m.id);
        const reactions = reactionsByMsg.get(mid) || {};
        if (m.sys) return { id: mid, sys: true, text: m.text, ts: toNum(m.created_at) };
        if (m.plan_what) {
          return {
            id: mid,
            from: m.user_id,
            plan: { what: m.plan_what, when: m.plan_when },
            ins: planMap.get(mid) || [],
            reactions,
            ts: toNum(m.created_at)
          };
        }
        return {
          id: mid,
          from: m.user_id,
          text: m.text,
          editedAt: toNum(m.edited_at),
          reactions,
          ts: toNum(m.created_at)
        };
      });

    const isCurrentMember = members.includes(currentUserId);
    const previewChat = isCurrentMember ? null : chat
      .filter(m => !m.sys && m.text)
      .slice(-2)
      .map(m => ({ from: m.from, text: m.text }));

    const gWaitlist = (waitlistByGroup.get(g.id) || []).map(w => w.user_id);
    const waitlistPosIdx = gWaitlist.indexOf(currentUserId);
    const waitlistPos = waitlistPosIdx >= 0 ? waitlistPosIdx + 1 : 0;

    const attendedDatesByUser = new Map();
    const pastDateSet = new Set();
    for (const a of gAtt) {
      if (a.session_date < currentSessionDate) pastDateSet.add(a.session_date);
      if (a.rsvp === 'going' || a.arrived_at) {
        let dates = attendedDatesByUser.get(a.user_id);
        if (!dates) {
          dates = new Set();
          attendedDatesByUser.set(a.user_id, dates);
        }
        dates.add(a.session_date);
      }
    }
    const recentAtt = [...pastDateSet].sort().reverse().slice(0, 3);
    const membersMeta = gMembers.map(m => {
      const userDates = attendedDatesByUser.get(m.user_id);
      const attendedCount = gAtt.filter(a => a.user_id === m.user_id && (a.rsvp === 'going' || a.arrived_at)).length;
      const activeRecently = recentAtt.length < 3
        || rsvp[m.user_id] === 'going'
        || (userDates ? recentAtt.some(d => userDates.has(d)) : false);
      const theirFriends = friendsOf[m.user_id] || new Set();
      let mutualFriends = 0;
      for (const fid of friendSet) {
        if (theirFriends.has(fid)) mutualFriends++;
      }
      return {
        userId: m.user_id,
        weeksIn: Math.max(attendedCount, Math.floor((nowTs - toNum(m.joined_at)) / (7 * 86400000))),
        attendedCount,
        inactive: !activeRecently && m.user_id !== g.host && m.user_id !== g.co_host,
        mutualFriends
      };
    });

    const hoursUntil = (nextSess.getTime() - nowTs) / 3600000;
    if (isCurrentMember && !rsvp[currentUserId] && hoursUntil > 0 && hoursUntil <= 24) {
      dynamicReminders.push({
        id: `rem-${g.id}-${currentSessionDate}`,
        type: 'rsvp_reminder',
        groupId: g.id,
        title: `Tomorrow: ${g.name}`,
        body: `Starts ${g.time} at ${g.place}. Let the group know if you are Going or Skipping.`,
        link: `#group-${g.id}`,
        read: false,
        createdAt: nowTs,
        actionable: true
      });
    }

    const skippedDates = gAtt
      .filter(a => a.user_id === currentUserId && a.rsvp === 'skip')
      .map(a => a.session_date);

    const fullGroup = {
      ...parsedBase,
      spot: isCurrentMember ? parsedBase.spot : '',
      pinnedMessageId: isCurrentMember ? parsedBase.pinnedMessageId : null,
      inviteToken: (isCurrentMember || g.host === currentUserId || g.co_host === currentUserId) ? (g.invite_token || null) : null,
      currentSessionDate,
      lastSessionYmd,
      inRatingWindow: isCurrentMember && isInRatingWindow(parsedBase, nowTs),
      lastSessionAttendees: isCurrentMember ? lastSessionAttendees : [],
      members,
      rsvp,
      arrived: isCurrentMember ? arrived : {},
      arrivalNotes: isCurrentMember ? arrivalNotes : {},
      welcomeBuddies: isCurrentMember ? welcomeBuddies : [],
      joinedAt,
      skippedDates,
      chat: isCurrentMember ? chat : [],
      previewChat,
      waitlist: gWaitlist,
      waitlistCount: gWaitlist.length,
      waitlistPos,
      myRating: myRatingRow ? Number(myRatingRow.rating) : null,
      membersMeta
    };

    const suggestion = computeSuggestion(fullGroup, me, friendSet);
    const distKm = computeDistanceKm(me, parsedBase.lat, parsedBase.lng);
    return {
      ...fullGroup,
      distKm: Number(distKm.toFixed(2)),
      matchScore: suggestion.score,
      matchReasons: suggestion.reasons,
      matchedInterestCount: suggestion.matchedInterestCount
    };
  });

  const visibleGroups = groups.filter(
    g => !g.friendsOnly || g.host === me.id || g.coHost === me.id || g.members.includes(me.id) || friendSet.has(g.host)
  );

  const storedNotifs = notifRows.map(n => ({
    id: toNum(n.id),
    type: n.type,
    groupId: n.group_id,
    title: n.title,
    body: n.body,
    link: n.link,
    read: Boolean(n.read),
    createdAt: toNum(n.created_at),
    actionable: false
  }));

  const notifications = [...dynamicReminders, ...storedNotifs];

  return {
    authenticated: true,
    me,
    people,
    friends,
    blocked,
    groups: visibleGroups,
    dms,
    wishes: wishRows,
    wishCounts,
    notifications
  };
}

export async function getPublicState(db, nowTs = Date.now()) {
  const [peopleRows, groupRows, memberRows, waitlistRows, allWishRows] = await Promise.all([
    db.all('SELECT * FROM public.users'),
    db.all('SELECT * FROM public.groups WHERE friends_only = FALSE ORDER BY created_at DESC'),
    db.all('SELECT group_id, user_id, joined_at FROM public.memberships ORDER BY joined_at ASC'),
    db.all('SELECT group_id, user_id FROM public.waitlist ORDER BY joined_at ASC'),
    db.all('SELECT cat, area FROM public.wishlist')
  ]);

  const peopleById = new Map(peopleRows.map(r => [r.id, r]));
  const wishCounts = {};
  for (const w of allWishRows) {
    wishCounts[w.cat] = (wishCounts[w.cat] || 0) + 1;
  }

  const membersByGroup = groupBy(memberRows, 'group_id');
  const waitlistByGroup = groupBy(waitlistRows, 'group_id');

  const publicUserIds = new Set();
  const groups = groupRows.map(g => {
    const members = (membersByGroup.get(g.id) || []).map(m => m.user_id);
    publicUserIds.add(g.host);
    if (g.co_host) publicUserIds.add(g.co_host);
    for (const uid of members) publicUserIds.add(uid);

    const parsedBase = {
      id: g.id,
      name: g.name,
      cat: g.cat,
      date: g.date,
      time: g.time,
      duration: Number(g.duration),
      weekly: Boolean(g.weekly),
      desc: g.desc,
      place: g.place,
      area: g.area,
      city: g.city || 'Heidelberg',
      country: g.country || 'Germany',
      currency: g.currency || 'EUR',
      timezone: g.timezone || 'Europe/Berlin',
      spot: '',
      tips: g.tips || '',
      icebreaker: '',
      lang: parseJsonArray(g.lang, ['English']),
      langLevel: g.lang_level || 'all',
      cost: Number(g.cost),
      size: Number(g.size),
      host: g.host,
      coHost: g.co_host || null,
      friendsOnly: false,
      lat: Number(g.lat),
      lng: Number(g.lng),
      pausedUntil: g.paused_until || null,
      pinnedMessageId: null,
      inviteToken: null
    };

    const nextSess = nextSessionDate(parsedBase, nowTs, false);
    const currentSessionDate = ymd(nextSess);
    const gWaitlistCount = (waitlistByGroup.get(g.id) || []).length;
    const distKm = computeDistanceKm('Bergheim', parsedBase.lat, parsedBase.lng);

    return {
      ...parsedBase,
      currentSessionDate,
      lastSessionYmd: null,
      inRatingWindow: false,
      lastSessionAttendees: [],
      members,
      rsvp: {},
      arrived: {},
      arrivalNotes: {},
      welcomeBuddies: [],
      joinedAt: {},
      skippedDates: [],
      chat: [],
      previewChat: null,
      waitlist: [],
      waitlistCount: gWaitlistCount,
      waitlistPos: 0,
      myRating: null,
      membersMeta: [],
      distKm: Number(distKm.toFixed(2)),
      matchScore: 0,
      matchReasons: [],
      matchedInterestCount: 0
    };
  });

  const people = {};
  for (const uid of publicUserIds) {
    const row = peopleById.get(uid);
    if (row) {
      people[uid] = {
        ...mapUserRow(row, { includePrivate: false }),
        mutualFriendCount: 0,
        metCount: 0
      };
    }
  }

  return {
    authenticated: false,
    me: null,
    people,
    friends: [],
    blocked: [],
    groups,
    dms: {},
    wishes: [],
    wishCounts,
    notifications: []
  };
}

export async function deleteUserAccount(db, userId) {
  const existing = await getUser(db, userId);
  if (!existing) return null;
  await db.transaction(async tx => {
    await tx.query(
      `UPDATE public.groups
       SET host = co_host, co_host = NULL
       WHERE host = $1 AND co_host IS NOT NULL AND co_host <> $1`,
      [userId]
    );
    await tx.query('DELETE FROM public.users WHERE id = $1', [userId]);
  });
  return { deleted: true, avatarUrl: existing.avatarUrl || '' };
}
