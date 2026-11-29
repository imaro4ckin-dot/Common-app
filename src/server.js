import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AREAS, CATS, LANGS, LANG_LEVELS, ymd } from './data.js';
import {
  AuthError,
  createAuthVerifier,
  createSseTicketStore,
  extractBearerToken,
  getAuthConfig
} from './auth.js';
import {
  createDb,
  createNotification,
  generateInviteToken,
  getFullState,
  getPublicState,
  getUser,
  getUserByCalendarToken,
  provisionUserFromAuth0,
  rotateCalendarToken,
  sanitizeAvatarUrl,
  seedDatabase
} from './db.js';
import { generateIcs, generateUserCalendarIcs } from './ics.js';
import {
  currencyForCountry,
  normalizeCountryName,
  normalizeCurrency,
  normalizeTimezone
} from '../public/countries.js';
import {
  getMondayTs,
  isInRatingWindow,
  lastSessionDate,
  nextSessionDate
} from '../public/schedule.js';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC_DIR = resolve(__dirname, '../public');
const DEFAULT_DB_PATH = resolve(__dirname, '../data/common.db');
const ENV_PATH = resolve(__dirname, '../.env');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const ALLOWED_REACTIONS = new Set(['👍', '🎉', '👋', '❤️', '😂']);

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

class HttpError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function json(res, status, data, extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 1024 * 1024) throw new HttpError('Payload too large', 413);
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError('Invalid JSON body', 400);
  }
}

function parseGroupRow(g) {
  return {
    ...g,
    weekly: Boolean(g.weekly),
    friendsOnly: Boolean(g.friends_only),
    lang: JSON.parse(g.lang),
    langLevel: g.lang_level || 'all',
    coHost: g.co_host || null,
    pausedUntil: g.paused_until || null
  };
}

export function createApp(db, opts = {}) {
  const getNow = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const env = opts.env || process.env;
  const authConfig = opts.authConfig || getAuthConfig(env);
  const verifier = typeof opts.verifyAccessToken === 'function'
    ? { config: authConfig, verifyAccessToken: opts.verifyAccessToken }
    : createAuthVerifier({ config: authConfig, fetchImpl: opts.fetchImpl, now: getNow });
  const sseTickets = createSseTicketStore({ now: getNow });
  const allowDemoReset = typeof opts.allowDemoReset === 'boolean'
    ? opts.allowDemoReset
    : String(env.ALLOW_DEMO_RESET || '').toLowerCase() === 'true';
  const sseClients = new Set();

  function attachMeta(payload) {
    return {
      ...payload,
      allowDemoReset,
      auth: { configured: authConfig.configured }
    };
  }

  async function requireAuth(req) {
    const token = extractBearerToken(req);
    if (!token) {
      throw new AuthError('Authentication required', 401, 'missing_token');
    }
    const claims = await verifier.verifyAccessToken(token);
    const { user } = provisionUserFromAuth0(db, claims);
    return { user, claims };
  }

  async function optionalAuth(req) {
    if (!req.headers?.authorization) return null;
    return requireAuth(req);
  }

  function broadcast(payload) {
    const msg = `data: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(msg);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  async function handler(req, res) {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const path = url.pathname;
    const method = req.method || 'GET';
    const nowTs = getNow();

    try {
      if (path === '/api/health' && method === 'GET') {
        return json(res, 200, { ok: true });
      }

      if (path === '/api/auth/config' && method === 'GET') {
        return json(res, 200, {
          configured: authConfig.configured,
          domain: authConfig.domain,
          clientId: authConfig.clientId,
          audience: authConfig.audience
        });
      }

      if (path === '/api/events/ticket' && method === 'POST') {
        const { user } = await requireAuth(req);
        const ticket = sseTickets.issue(user.id);
        return json(res, 200, { ticket });
      }

      if (path === '/api/events' && method === 'GET') {
        const ticket = url.searchParams.get('ticket');
        const userId = sseTickets.consume(ticket);
        if (!userId) {
          return json(res, 401, { error: 'Valid SSE ticket required' });
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive'
        });
        res.write(`data: ${JSON.stringify({ type: 'connected', userId })}\n\n`);
        sseClients.add(res);
        const keepAlive = setInterval(() => {
          try { res.write(': keepalive\n\n'); } catch { clearInterval(keepAlive); }
        }, 25000);
        keepAlive.unref();
        req.on('close', () => {
          clearInterval(keepAlive);
          sseClients.delete(res);
        });
        return;
      }

      if (path === '/api/state' && method === 'GET') {
        const auth = await optionalAuth(req);
        if (!auth) {
          return json(res, 200, attachMeta(getPublicState(db, nowTs)));
        }
        return json(res, 200, attachMeta(getFullState(db, auth.user.id, nowTs)));
      }

      if (path === '/api/me' && method === 'PATCH') {
        const { user: existing } = await requireAuth(req);
        const body = await readBody(req);

        const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 40) : existing.name;
        const since = typeof body.since === 'string' && body.since.trim() ? body.since.trim().slice(0, 60) : existing.since;
        const intro = typeof body.intro === 'string' ? body.intro.trim().slice(0, 200) : existing.intro;
        const country = typeof body.country === 'string' && body.country.trim()
          ? normalizeCountryName(body.country, existing.country)
          : existing.country;
        const city = typeof body.city === 'string' && body.city.trim() ? body.city.trim().slice(0, 60) : existing.city;
        const area = typeof body.area === 'string'
          ? (body.area.trim().slice(0, 60) || city)
          : (city !== existing.city ? city : existing.area);
        const preset = AREAS[area];
        const homeLat = Number.isFinite(Number(body.homeLat)) && Math.abs(Number(body.homeLat)) <= 90
          ? Number(body.homeLat)
          : (body.area && body.area !== existing.area && preset ? preset[0] : existing.homeLat);
        const homeLng = Number.isFinite(Number(body.homeLng)) && Math.abs(Number(body.homeLng)) <= 180
          ? Number(body.homeLng)
          : (body.area && body.area !== existing.area && preset ? preset[1] : existing.homeLng);

        const languages = Array.isArray(body.languages) && body.languages.length
          ? body.languages.filter(l => LANGS.includes(l))
          : existing.languages;
        const interests = Array.isArray(body.interests)
          ? body.interests.map(i => String(i).trim()).filter(Boolean).slice(0, 12)
          : existing.interests;
        const availability = Array.isArray(body.availability)
          ? body.availability.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6)
          : existing.availability;
        const newHere = typeof body.newHere === 'boolean' ? (body.newHere ? 1 : 0) : (existing.newHere ? 1 : 0);
        let avatarUrl = existing.avatarUrl || '';
        if (typeof body.avatarUrl === 'string') {
          const clean = sanitizeAvatarUrl(body.avatarUrl);
          if (clean === null) return json(res, 400, { error: 'Avatar must be an https:// image URL or small PNG/JPEG/WebP upload' });
          avatarUrl = clean;
        }

        db.prepare(`
          UPDATE users
          SET name = ?, since = ?, intro = ?, country = ?, city = ?, area = ?, home_lat = ?, home_lng = ?, languages = ?, interests = ?, availability = ?, new_here = ?, avatar_url = ?
          WHERE id = ?
        `).run(
          name, since, intro, country, city, area, homeLat, homeLng,
          JSON.stringify(languages), JSON.stringify(interests), JSON.stringify(availability),
          newHere, avatarUrl, existing.id
        );

        broadcast({ type: 'state_changed' });
        return json(res, 200, attachMeta(getFullState(db, existing.id, nowTs)));
      }

      if (path === '/api/me/calendar-token/rotate' && method === 'POST') {
        const { user } = await requireAuth(req);
        rotateCalendarToken(db, user.id);
        return json(res, 200, attachMeta(getFullState(db, user.id, nowTs)));
      }

      if (path === '/api/notifications/read' && method === 'POST') {
        const { user } = await requireAuth(req);
        db.prepare('UPDATE notifications SET read = 1 WHERE user_id = ?').run(user.id);
        return json(res, 200, attachMeta(getFullState(db, user.id, nowTs)));
      }

      // Personal calendar subscription feed (.ics) authenticated by per-user calendar token
      const tokenCalMatch = path.match(/^\/api\/calendar\/([a-z0-9_-]{16,128})\.ics$/i);
      if (tokenCalMatch && method === 'GET') {
        const user = getUserByCalendarToken(db, tokenCalMatch[1]);
        if (!user) return json(res, 404, { error: 'Calendar feed not found' });

        const full = getFullState(db, user.id, nowTs);
        const joined = full.groups.filter(g => g.members.includes(user.id));
        const ics = generateUserCalendarIcs(user, joined, { nowTs });
        res.writeHead(200, {
          'Content-Type': 'text/calendar; charset=utf-8',
          'Content-Disposition': 'attachment; filename="common-schedule.ics"'
        });
        return res.end(ics);
      }

      if (path === '/api/groups' && method === 'POST') {
        const { user: me } = await requireAuth(req);
        const currentUserId = me.id;
        const body = await readBody(req);
        const name = String(body.name || '').trim().slice(0, 60);
        const place = String(body.place || '').trim().slice(0, 60);
        const cat = CATS[body.cat] ? body.cat : null;
        const date = String(body.date || '');
        const time = String(body.time || '');

        if (!name || !place || !cat || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
          return json(res, 400, { error: 'Please provide valid group name, category, date, time, and place.' });
        }

        const city = String(body.city || '').trim().slice(0, 60) || me?.city || 'Heidelberg';
        const area = String(body.area || '').trim().slice(0, 60) || (city === me?.city ? me?.area : city) || city;
        const country = normalizeCountryName(body.country, me?.country || 'Germany');
        const currency = normalizeCurrency(body.currency, currencyForCountry(country));
        const timezone = normalizeTimezone(body.timezone, 'Europe/Berlin');
        const inviteToken = generateInviteToken();
        const [aLat, aLng] = AREAS[area] || [me?.homeLat || 49.4093, me?.homeLng || 8.7100];
        const id = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        const duration = [30, 45, 60, 90, 120].includes(Number(body.duration)) ? Number(body.duration) : 60;
        const weekly = body.weekly === false ? 0 : 1;
        const desc = String(body.desc || '').trim().slice(0, 200) || 'A small group, a shared interest and a reason to meet again.';
        const spot = String(body.spot || '').trim().slice(0, 90) || "I'll wave when you arrive";
        const tips = String(body.tips || '').trim().slice(0, 200);
        const icebreaker = String(body.icebreaker || '').trim().slice(0, 140);
        const lang = Array.isArray(body.lang) && body.lang.length ? body.lang.filter(l => LANGS.includes(l)) : ['English'];
        const langLevel = LANG_LEVELS[body.langLevel] ? body.langLevel : 'all';
        const cost = Number.isFinite(Number(body.cost)) ? Math.max(0, Math.min(100000, Math.round(Number(body.cost)))) : 0;
        const size = Math.max(3, Math.min(12, Number(body.size) || 6));
        const friendsOnly = body.friendsOnly ? 1 : 0;
        const jitter = 0.0015;
        const clientLat = Number(body.lat);
        const clientLng = Number(body.lng);
        const lat = Number.isFinite(clientLat) && clientLat >= -90 && clientLat <= 90
          ? clientLat : aLat + (Math.random() - 0.5) * jitter;
        const lng = Number.isFinite(clientLng) && clientLng >= -180 && clientLng <= 180
          ? clientLng : aLng + (Math.random() - 0.5) * jitter;

        db.prepare(`
          INSERT INTO groups (id, name, cat, date, time, duration, weekly, desc, place, area, city, country, currency, timezone, spot, tips, icebreaker, lang, lang_level, cost, size, host, co_host, friends_only, lat, lng, paused_until, invite_token, pinned_message_id, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?, NULL, ?)
        `).run(id, name, cat, date, time, duration, weekly, desc, place, area, city, country, currency, timezone, spot, tips, icebreaker, JSON.stringify(lang), langLevel, cost, size, currentUserId, friendsOnly, lat, lng, inviteToken, nowTs);

        db.prepare('INSERT INTO memberships (group_id, user_id, rsvp, joined_at) VALUES (?, ?, ?, ?)').run(id, currentUserId, 'going', nowTs);
        db.prepare(`
          INSERT INTO session_attendance (group_id, user_id, session_date, rsvp, arrived_at, arrival_note, welcome_buddy)
          VALUES (?, ?, ?, 'going', NULL, '', 1)
        `).run(id, currentUserId, date);
        db.prepare('INSERT INTO messages (group_id, user_id, sys, text, created_at) VALUES (?, ?, 1, ?, ?)').run(
          id, null, 'Group started. Say hello when the first person joins.', nowTs
        );

        // If spun off from a full group's waitlist, invite the other waitlisted people
        if (typeof body.spinoffFrom === 'string' && body.spinoffFrom.trim()) {
          const sourceId = body.spinoffFrom.trim();
          const sourceGroup = db.prepare('SELECT name FROM groups WHERE id = ?').get(sourceId);
          const peers = db.prepare('SELECT user_id FROM waitlist WHERE group_id = ? AND user_id != ?').all(sourceId, currentUserId);
          for (const peer of peers) {
            createNotification(db, {
              userId: peer.user_id,
              type: 'spinoff_invite',
              groupId: id,
              title: `New spin-off: ${name}`,
              body: `${me?.name || 'Someone'} from the ${sourceGroup?.name || 'group'} waitlist started a second table on ${date} at ${time}.`,
              link: `#group-${id}`
            });
          }
        }

        broadcast({ type: 'state_changed', groupId: id });
        return json(res, 201, { id, state: attachMeta(getFullState(db, currentUserId, nowTs)) });
      }

      if (path === '/api/wishlist' && method === 'POST') {
        const { user } = await requireAuth(req);
        const currentUserId = user.id;
        const body = await readBody(req);
        const cat = String(body.cat || '').trim();
        const area = String(body.area || '').trim() || 'any';
        if (!CATS[cat]) return json(res, 400, { error: 'Invalid category' });

        const existing = db.prepare('SELECT 1 FROM wishlist WHERE user_id = ? AND cat = ? AND area = ?').get(currentUserId, cat, area);
        if (existing) {
          db.prepare('DELETE FROM wishlist WHERE user_id = ? AND cat = ? AND area = ?').run(currentUserId, cat, area);
        } else {
          db.prepare('INSERT INTO wishlist (user_id, cat, area, created_at) VALUES (?, ?, ?, ?)').run(currentUserId, cat, area, nowTs);
        }
        broadcast({ type: 'state_changed' });
        return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
      }

      // Host/Co-host group details patch
      const groupPatchMatch = path.match(/^\/api\/groups\/([a-z0-9_-]+)$/i);
      if (groupPatchMatch && method === 'PATCH') {
        const { user } = await requireAuth(req);
        const currentUserId = user.id;
        const groupId = groupPatchMatch[1];
        const group = db.prepare('SELECT * FROM groups WHERE id = ?').get(groupId);
        if (!group) return json(res, 404, { error: 'Group not found' });
        if (group.host !== currentUserId && group.co_host !== currentUserId) {
          return json(res, 403, { error: 'Only host or co-host can update group details' });
        }

        const body = await readBody(req);

        // Operational fields (host + co-host)
        const icebreaker = typeof body.icebreaker === 'string' ? body.icebreaker.trim().slice(0, 140) : group.icebreaker;
        const tips = typeof body.tips === 'string' ? body.tips.trim().slice(0, 200) : group.tips;
        const spot = typeof body.spot === 'string' && body.spot.trim() ? body.spot.trim().slice(0, 90) : group.spot;
        let coHost = group.co_host;
        if (body.coHost === null || body.coHost === '') {
          coHost = null;
        } else if (typeof body.coHost === 'string' && body.coHost !== group.host) {
          const isMem = db.prepare('SELECT 1 FROM memberships WHERE group_id = ? AND user_id = ?').get(groupId, body.coHost);
          if (!isMem) return json(res, 400, { error: 'Co-host must be a current member' });
          coHost = body.coHost;
        }

        // Full group edit fields (host only)
        let name = group.name, desc = group.desc, place = group.place, area = group.area, city = group.city, country = group.country || 'Germany';
        let currency = group.currency || 'EUR', timezone = group.timezone || 'Europe/Berlin';
        let date = group.date, time = group.time, duration = group.duration, weekly = group.weekly;
        let lang = group.lang, langLevel = group.lang_level, cost = group.cost, size = group.size;
        let friendsOnly = group.friends_only, lat = group.lat, lng = group.lng;

        if (group.host === currentUserId && body.name !== undefined) {
          const memberCount = db.prepare('SELECT COUNT(*) AS c FROM memberships WHERE group_id = ?').get(groupId).c;
          if (typeof body.name === 'string' && body.name.trim()) name = body.name.trim().slice(0, 60);
          if (typeof body.desc === 'string') desc = body.desc.trim().slice(0, 200);
          if (typeof body.place === 'string' && body.place.trim()) place = body.place.trim().slice(0, 60);
          if (typeof body.area === 'string' && body.area.trim()) area = body.area.trim();
          if (typeof body.city === 'string' && body.city.trim()) city = body.city.trim().slice(0, 60);
          if (typeof body.country === 'string' && body.country.trim()) country = normalizeCountryName(body.country, country);
          if (typeof body.currency === 'string' && body.currency.trim()) currency = normalizeCurrency(body.currency, currency);
          if (typeof body.timezone === 'string' && body.timezone.trim()) timezone = normalizeTimezone(body.timezone, timezone);
          if (typeof body.date === 'string' && body.date.trim()) date = body.date.trim();
          if (typeof body.time === 'string' && body.time.trim()) time = body.time.trim();
          if (typeof body.duration === 'number') duration = Math.max(15, Math.min(360, body.duration));
          if (typeof body.weekly === 'boolean') weekly = body.weekly ? 1 : 0;
          if (Array.isArray(body.lang) && body.lang.length) lang = JSON.stringify(body.lang);
          if (typeof body.langLevel === 'string') langLevel = body.langLevel;
          if (typeof body.cost === 'number') cost = Math.max(0, Math.min(100000, Math.round(body.cost)));
          if (typeof body.size === 'number') size = Math.max(memberCount, Math.min(20, body.size));
          if (typeof body.friendsOnly === 'boolean') friendsOnly = body.friendsOnly ? 1 : 0;
          if (typeof body.lat === 'number' && typeof body.lng === 'number') { lat = body.lat; lng = body.lng; }
        }

        db.prepare(`UPDATE groups SET
          name=?, desc=?, place=?, area=?, city=?, country=?, currency=?, timezone=?, date=?, time=?, duration=?, weekly=?,
          lang=?, lang_level=?, cost=?, size=?, friends_only=?, lat=?, lng=?,
          icebreaker=?, tips=?, spot=?, co_host=? WHERE id=?`)
          .run(name, desc, place, area, city, country, currency, timezone, date, time, duration, weekly,
               lang, langLevel, cost, size, friendsOnly, lat, lng,
               icebreaker, tips, spot, coHost, groupId);
        broadcast({ type: 'state_changed', groupId });
        return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
      }

      const groupMatch = path.match(/^\/api\/groups\/([a-z0-9_-]+)\/(join|leave|rsvp|messages|calendar\.ics|arrive|welcome-buddy|waitlist|rate|pause|transfer|kick|delete)$/i);
      if (groupMatch) {
        const [, groupId, action] = groupMatch;
        const groupRow = db.prepare('SELECT * FROM groups WHERE id = ?').get(groupId);
        if (!groupRow) return json(res, 404, { error: 'Group not found' });
        const group = parseGroupRow(groupRow);
        const sessDate = ymd(nextSessionDate(group, nowTs, false));

        if (action === 'calendar.ics' && method === 'GET') {
          let calUser = null;
          const tokenParam = url.searchParams.get('token');
          if (tokenParam) {
            calUser = getUserByCalendarToken(db, tokenParam);
          } else {
            const auth = await optionalAuth(req);
            calUser = auth?.user || null;
          }

          const isMember = calUser
            ? Boolean(db.prepare('SELECT 1 FROM memberships WHERE group_id = ? AND user_id = ?').get(groupId, calUser.id))
            : false;

          if (group.friendsOnly) {
            const isFriendOfHost = calUser
              ? Boolean(db.prepare('SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?').get(calUser.id, group.host))
              : false;
            if (!calUser || (!isMember && group.host !== calUser.id && group.coHost !== calUser.id && !isFriendOfHost)) {
              return json(res, 403, { error: 'This calendar invite is for group members only' });
            }
          }

          const skippedRows = calUser && isMember
            ? db.prepare(`
                SELECT session_date FROM session_attendance
                WHERE group_id = ? AND user_id = ? AND rsvp = 'skip'
              `).all(groupId, calUser.id)
            : [];
          const icsGroup = isMember ? group : { ...group, spot: '' };
          const ics = generateIcs(icsGroup, {
            nowTs,
            skippedDates: skippedRows.map(r => r.session_date)
          });
          res.writeHead(200, {
            'Content-Type': 'text/calendar; charset=utf-8',
            'Content-Disposition': `attachment; filename="${group.id}-meetup.ics"`
          });
          return res.end(ics);
        }

        const { user: authUser } = await requireAuth(req);
        const currentUserId = authUser.id;

        if (action === 'join' && method === 'POST') {
          const body = await readBody(req);
          const members = db.prepare('SELECT user_id FROM memberships WHERE group_id = ?').all(groupId).map(r => r.user_id);
          if (members.includes(currentUserId)) return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
          if (group.friendsOnly && group.host !== currentUserId && group.coHost !== currentUserId) {
            const isFriendOfHost = db.prepare('SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?').get(currentUserId, group.host);
            const hasValidInvite = typeof body.inviteToken === 'string' && body.inviteToken.trim() && body.inviteToken.trim() === groupRow.invite_token;
            if (!isFriendOfHost && !hasValidInvite) return json(res, 403, { error: 'This group is friends-only' });
          }
          if (members.length >= group.size) return json(res, 409, { error: 'This group is full' });

          db.prepare('INSERT INTO memberships (group_id, user_id, rsvp, joined_at) VALUES (?, ?, NULL, ?)').run(groupId, currentUserId, nowTs);
          db.prepare('DELETE FROM waitlist WHERE group_id = ? AND user_id = ?').run(groupId, currentUserId);
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, { ...attachMeta(getFullState(db, currentUserId, nowTs)), showIntro: true });
        }

        if (action === 'leave' && method === 'POST') {
          if (group.host === currentUserId) return json(res, 400, { error: 'Hosts cannot leave their own group' });
          db.prepare('DELETE FROM memberships WHERE group_id = ? AND user_id = ?').run(groupId, currentUserId);
          db.prepare('DELETE FROM session_attendance WHERE group_id = ? AND user_id = ? AND session_date >= ?').run(groupId, currentUserId, sessDate);
          if (group.coHost === currentUserId) {
            db.prepare('UPDATE groups SET co_host = NULL WHERE id = ?').run(groupId);
          }
          db.prepare(`
            DELETE FROM plan_participants
            WHERE user_id = ? AND message_id IN (SELECT id FROM messages WHERE group_id = ?)
          `).run(currentUserId, groupId);

          // Auto-promote first waitlister & notify them
          const next = db.prepare('SELECT user_id FROM waitlist WHERE group_id = ? ORDER BY joined_at ASC LIMIT 1').get(groupId);
          if (next) {
            db.prepare('INSERT INTO memberships (group_id, user_id, rsvp, joined_at) VALUES (?, ?, NULL, ?)').run(groupId, next.user_id, nowTs);
            db.prepare('DELETE FROM waitlist WHERE group_id = ? AND user_id = ?').run(groupId, next.user_id);
            const promotedUser = db.prepare('SELECT name FROM users WHERE id = ?').get(next.user_id);
            db.prepare('INSERT INTO messages (group_id, user_id, sys, text, created_at) VALUES (?, ?, 1, ?, ?)').run(
              groupId, null, `${promotedUser?.name || 'Someone'} joined from the waitlist.`, nowTs
            );
            createNotification(db, {
              userId: next.user_id,
              type: 'waitlist_promoted',
              groupId,
              title: `Spot opened in ${group.name}!`,
              body: `You moved off the waitlist and are now in the group. Tap Going or Skip for ${sessDate}.`,
              link: `#group-${groupId}`
            });
          }

          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'rsvp' && method === 'POST') {
          const body = await readBody(req);
          if (body.status !== 'going' && body.status !== 'skip') {
            return json(res, 400, { error: 'Invalid RSVP status' });
          }
          const membership = db.prepare('SELECT 1 FROM memberships WHERE group_id = ? AND user_id = ?').get(groupId, currentUserId);
          if (!membership) return json(res, 403, { error: 'Join the group before RSVPing' });

          db.prepare('UPDATE memberships SET rsvp = ? WHERE group_id = ? AND user_id = ?').run(body.status, groupId, currentUserId);
          db.prepare(`
            INSERT INTO session_attendance (group_id, user_id, session_date, rsvp, arrived_at, arrival_note, welcome_buddy)
            VALUES (?, ?, ?, ?, NULL, '', 0)
            ON CONFLICT(group_id, user_id, session_date) DO UPDATE SET rsvp = excluded.rsvp
          `).run(groupId, currentUserId, sessDate, body.status);

          let milestone = null;
          if (body.status === 'going') {
            const distinctAtt = db.prepare(`
              SELECT COUNT(DISTINCT group_id || ':' || session_date) AS c
              FROM session_attendance
              WHERE user_id = ? AND (rsvp = 'going' OR arrived_at IS NOT NULL)
            `).get(currentUserId).c;
            if ([4, 10, 20, 50].includes(distinctAtt)) milestone = distinctAtt;
          }

          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, { ...attachMeta(getFullState(db, currentUserId, nowTs)), milestone });
        }

        if (action === 'arrive' && method === 'POST') {
          const membership = db.prepare('SELECT 1 FROM memberships WHERE group_id = ? AND user_id = ?').get(groupId, currentUserId);
          if (!membership) return json(res, 403, { error: 'Join the group first' });

          const body = await readBody(req);
          const noteProvided = typeof body.note === 'string';
          const cleanNote = noteProvided ? body.note.trim().slice(0, 80) : null;
          const existing = db.prepare(`
            SELECT arrived_at, arrival_note FROM session_attendance
            WHERE group_id = ? AND user_id = ? AND session_date = ?
          `).get(groupId, currentUserId, sessDate);

          const isArrived = Boolean(existing?.arrived_at);
          if (body.noteOnly && isArrived) {
            db.prepare(`
              UPDATE session_attendance SET arrival_note = ?
              WHERE group_id = ? AND user_id = ? AND session_date = ?
            `).run(cleanNote || '', groupId, currentUserId, sessDate);
          } else {
            const nextArrivedAt = isArrived ? null : nowTs;
            const nextNote = nextArrivedAt ? (cleanNote ?? existing?.arrival_note ?? '') : '';
            db.prepare(`
              INSERT INTO session_attendance (group_id, user_id, session_date, rsvp, arrived_at, arrival_note, welcome_buddy)
              VALUES (?, ?, ?, 'going', ?, ?, 0)
              ON CONFLICT(group_id, user_id, session_date) DO UPDATE SET
                arrived_at = excluded.arrived_at,
                arrival_note = excluded.arrival_note,
                rsvp = COALESCE(session_attendance.rsvp, 'going')
            `).run(groupId, currentUserId, sessDate, nextArrivedAt, nextNote);
          }

          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'welcome-buddy' && method === 'POST') {
          const membership = db.prepare('SELECT 1 FROM memberships WHERE group_id = ? AND user_id = ?').get(groupId, currentUserId);
          if (!membership) return json(res, 403, { error: 'Join the group first' });

          const existing = db.prepare(`
            SELECT welcome_buddy FROM session_attendance
            WHERE group_id = ? AND user_id = ? AND session_date = ?
          `).get(groupId, currentUserId, sessDate);

          const nextBuddy = existing?.welcome_buddy ? 0 : 1;
          db.prepare(`
            INSERT INTO session_attendance (group_id, user_id, session_date, rsvp, arrived_at, arrival_note, welcome_buddy)
            VALUES (?, ?, ?, 'going', NULL, '', ?)
            ON CONFLICT(group_id, user_id, session_date) DO UPDATE SET welcome_buddy = excluded.welcome_buddy
          `).run(groupId, currentUserId, sessDate, nextBuddy);

          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'messages' && method === 'POST') {
          const membership = db.prepare('SELECT 1 FROM memberships WHERE group_id = ? AND user_id = ?').get(groupId, currentUserId);
          if (!membership) return json(res, 403, { error: 'Join the group to post in chat' });

          const body = await readBody(req);
          if (body.plan && typeof body.plan === 'object') {
            const what = String(body.plan.what || '').trim().slice(0, 80);
            const whenTxt = String(body.plan.when || '').trim().slice(0, 40);
            if (!what || !whenTxt) return json(res, 400, { error: 'Plan requires what and when' });

            const info = db.prepare('INSERT INTO messages (group_id, user_id, sys, plan_what, plan_when, created_at) VALUES (?, ?, 0, ?, ?, ?)').run(
              groupId, currentUserId, what, whenTxt, nowTs
            );
            db.prepare('INSERT INTO plan_participants (message_id, user_id) VALUES (?, ?)').run(Number(info.lastInsertRowid), currentUserId);
            broadcast({ type: 'state_changed', groupId });
            return json(res, 201, attachMeta(getFullState(db, currentUserId, nowTs)));
          }

          const text = String(body.text || '').trim().slice(0, 400);
          if (!text) return json(res, 400, { error: 'Message text is required' });
          db.prepare('INSERT INTO messages (group_id, user_id, sys, text, created_at) VALUES (?, ?, 0, ?, ?)').run(
            groupId, currentUserId, text, nowTs
          );
          broadcast({ type: 'state_changed', groupId });
          return json(res, 201, attachMeta(getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'waitlist' && method === 'POST') {
          const membership = db.prepare('SELECT 1 FROM memberships WHERE group_id = ? AND user_id = ?').get(groupId, currentUserId);
          if (membership) return json(res, 400, { error: 'You are already a member of this group' });

          const existing = db.prepare('SELECT 1 FROM waitlist WHERE group_id = ? AND user_id = ?').get(groupId, currentUserId);
          if (existing) {
            db.prepare('DELETE FROM waitlist WHERE group_id = ? AND user_id = ?').run(groupId, currentUserId);
          } else {
            if (group.friendsOnly && group.host !== currentUserId && group.coHost !== currentUserId) {
              const isFriendOfHost = db.prepare('SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?').get(currentUserId, group.host);
              if (!isFriendOfHost) return json(res, 403, { error: 'This group is friends-only' });
            }
            const memberCount = db.prepare('SELECT COUNT(*) AS c FROM memberships WHERE group_id = ?').get(groupId).c;
            if (memberCount < group.size) return json(res, 400, { error: 'Group is not full — you can join directly' });
            db.prepare('INSERT INTO waitlist (group_id, user_id, joined_at) VALUES (?, ?, ?)').run(groupId, currentUserId, nowTs);
          }
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'rate' && method === 'POST') {
          const membership = db.prepare('SELECT 1 FROM memberships WHERE group_id = ? AND user_id = ?').get(groupId, currentUserId);
          if (!membership) return json(res, 403, { error: 'You are not a member of this group' });

          const body = await readBody(req);
          if (body.rating !== 1 && body.rating !== -1) return json(res, 400, { error: 'Rating must be 1 or -1' });

          if (!isInRatingWindow(group, nowTs)) {
            return json(res, 400, { error: 'Rating only allowed within 6 hours after the meetup ends' });
          }

          const lastSess = lastSessionDate(group, nowTs);
          const endTs = lastSess.getTime() + group.duration * 60000;
          const weekTs = getMondayTs(endTs);
          db.prepare(`
            INSERT INTO meetup_ratings (group_id, user_id, week_ts, rating)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(group_id, user_id, week_ts) DO UPDATE SET rating = excluded.rating
          `).run(groupId, currentUserId, weekTs, body.rating);

          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'pause' && method === 'POST') {
          if (group.host !== currentUserId && group.coHost !== currentUserId) {
            return json(res, 403, { error: 'Only the host can pause the group' });
          }
          const isPaused = group.pausedUntil && new Date(group.pausedUntil) > new Date(nowTs);
          if (isPaused) {
            db.prepare('UPDATE groups SET paused_until = NULL WHERE id = ?').run(groupId);
          } else {
            const twoWeeks = new Date(nowTs);
            twoWeeks.setDate(twoWeeks.getDate() + 14);
            db.prepare('UPDATE groups SET paused_until = ? WHERE id = ?').run(ymd(twoWeeks), groupId);
          }
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'transfer' && method === 'POST') {
          if (group.host !== currentUserId) return json(res, 403, { error: 'Only the host can transfer hosting' });
          const body = await readBody(req);
          const newHostId = String(body.newHost || '').trim();
          if (!newHostId) return json(res, 400, { error: 'newHost is required' });
          const isMemberCheck = db.prepare('SELECT 1 FROM memberships WHERE group_id = ? AND user_id = ?').get(groupId, newHostId);
          if (!isMemberCheck) return json(res, 400, { error: 'New host must be a current member' });
          const targetUser = db.prepare('SELECT name FROM users WHERE id = ?').get(newHostId);
          if (!targetUser) return json(res, 404, { error: 'User not found' });

          db.prepare('UPDATE groups SET host = ?, co_host = CASE WHEN co_host = ? THEN NULL ELSE co_host END WHERE id = ?')
            .run(newHostId, newHostId, groupId);
          db.prepare('INSERT INTO messages (group_id, user_id, sys, text, created_at) VALUES (?, ?, 1, ?, ?)').run(
            groupId, null, `${targetUser.name} is now hosting the group.`, nowTs
          );
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'kick' && method === 'POST') {
          if (group.host !== currentUserId) return json(res, 403, { error: 'Only the host can remove members' });
          const body = await readBody(req);
          const targetId = String(body.userId || '').trim();
          if (!targetId) return json(res, 400, { error: 'userId is required' });
          if (targetId === group.host) return json(res, 400, { error: 'Cannot remove the host' });
          const isMemberCheck = db.prepare('SELECT 1 FROM memberships WHERE group_id = ? AND user_id = ?').get(groupId, targetId);
          if (!isMemberCheck) return json(res, 400, { error: 'User is not a member' });

          db.prepare('DELETE FROM memberships WHERE group_id = ? AND user_id = ?').run(groupId, targetId);
          db.prepare(`
            DELETE FROM plan_participants
            WHERE user_id = ? AND message_id IN (SELECT id FROM messages WHERE group_id = ?)
          `).run(targetId, groupId);
          const kicked = db.prepare('SELECT name FROM users WHERE id = ?').get(targetId);
          db.prepare('INSERT INTO messages (group_id, user_id, sys, text, created_at) VALUES (?, ?, 1, ?, ?)').run(
            groupId, null, `${kicked?.name || 'A member'} left the group.`, nowTs
          );
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'delete' && method === 'POST') {
          if (group.host !== currentUserId) return json(res, 403, { error: 'Only the host can delete the group' });
          db.prepare('DELETE FROM groups WHERE id = ?').run(groupId);
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
        }
      }

      // Invite preview & token rotation
      const invitePreviewMatch = path.match(/^\/api\/groups\/([a-z0-9_-]+)\/invite$/i);
      if (invitePreviewMatch && method === 'GET') {
        const groupId = invitePreviewMatch[1];
        const token = String(url.searchParams.get('token') || '').trim();
        const row = db.prepare('SELECT * FROM groups WHERE id = ?').get(groupId);
        if (!row) return json(res, 404, { error: 'Group not found' });
        if (row.friends_only && (!token || token !== row.invite_token)) {
          return json(res, 403, { error: 'Invalid or expired invite link' });
        }
        const hostRow = db.prepare('SELECT name FROM users WHERE id = ?').get(row.host);
        const membersCount = db.prepare('SELECT COUNT(*) AS c FROM memberships WHERE group_id = ?').get(groupId).c;
        return json(res, 200, {
          valid: true,
          group: {
            id: row.id,
            name: row.name,
            cat: row.cat,
            desc: row.desc,
            date: row.date,
            time: row.time,
            duration: row.duration,
            weekly: Boolean(row.weekly),
            place: row.place,
            area: row.area,
            city: row.city || 'Heidelberg',
            country: row.country || 'Germany',
            currency: row.currency || 'EUR',
            timezone: row.timezone || 'Europe/Berlin',
            lang: JSON.parse(row.lang),
            langLevel: row.lang_level || 'all',
            cost: row.cost,
            size: row.size,
            friendsOnly: Boolean(row.friends_only),
            membersCount,
            hostName: hostRow?.name || 'Host'
          }
        });
      }

      const inviteRotateMatch = path.match(/^\/api\/groups\/([a-z0-9_-]+)\/invite\/rotate$/i);
      if (inviteRotateMatch && method === 'POST') {
        const { user } = await requireAuth(req);
        const groupId = inviteRotateMatch[1];
        const row = db.prepare('SELECT host FROM groups WHERE id = ?').get(groupId);
        if (!row) return json(res, 404, { error: 'Group not found' });
        if (row.host !== user.id) return json(res, 403, { error: 'Only the host can reset the invite link' });
        db.prepare('UPDATE groups SET invite_token = ? WHERE id = ?').run(generateInviteToken(), groupId);
        broadcast({ type: 'state_changed', groupId });
        return json(res, 200, attachMeta(getFullState(db, user.id, nowTs)));
      }

      // Chat message reactions, edit, delete & pin
      const msgActionMatch = path.match(/^\/api\/groups\/([a-z0-9_-]+)\/messages\/(\d+)(?:\/(react|pin))?$/i);
      if (msgActionMatch) {
        const { user } = await requireAuth(req);
        const currentUserId = user.id;
        const [, groupId, msgIdStr, subAction] = msgActionMatch;
        const msgId = Number(msgIdStr);
        const grp = db.prepare('SELECT host, co_host, pinned_message_id FROM groups WHERE id = ?').get(groupId);
        if (!grp) return json(res, 404, { error: 'Group not found' });
        const membership = db.prepare('SELECT 1 FROM memberships WHERE group_id = ? AND user_id = ?').get(groupId, currentUserId);
        if (!membership) return json(res, 403, { error: 'Join the group first' });
        const msg = db.prepare('SELECT * FROM messages WHERE id = ? AND group_id = ?').get(msgId, groupId);
        if (!msg) return json(res, 404, { error: 'Message not found' });

        if (subAction === 'react' && method === 'POST') {
          if (msg.sys) return json(res, 400, { error: 'Cannot react to system messages' });
          const body = await readBody(req);
          const emoji = String(body.emoji || '').trim();
          if (!ALLOWED_REACTIONS.has(emoji)) return json(res, 400, { error: 'Unsupported reaction' });
          const existing = db.prepare('SELECT 1 FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').get(msgId, currentUserId, emoji);
          if (existing) {
            db.prepare('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').run(msgId, currentUserId, emoji);
          } else {
            db.prepare('INSERT INTO message_reactions (message_id, user_id, emoji) VALUES (?, ?, ?)').run(msgId, currentUserId, emoji);
          }
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
        }

        if (subAction === 'pin' && method === 'POST') {
          if (grp.host !== currentUserId && grp.co_host !== currentUserId) {
            return json(res, 403, { error: 'Only host or co-host can pin messages' });
          }
          if (msg.sys) return json(res, 400, { error: 'Cannot pin system messages' });
          const nextPinned = grp.pinned_message_id === msgId ? null : msgId;
          db.prepare('UPDATE groups SET pinned_message_id = ? WHERE id = ?').run(nextPinned, groupId);
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
        }

        if (!subAction && method === 'PATCH') {
          if (msg.sys || msg.plan_what) return json(res, 400, { error: 'Only text messages can be edited' });
          if (msg.user_id !== currentUserId) return json(res, 403, { error: 'You can only edit your own messages' });
          const body = await readBody(req);
          const text = String(body.text || '').trim().slice(0, 400);
          if (!text) return json(res, 400, { error: 'Message text is required' });
          db.prepare('UPDATE messages SET text = ?, edited_at = ? WHERE id = ?').run(text, nowTs, msgId);
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
        }

        if (!subAction && method === 'DELETE') {
          if (msg.sys) return json(res, 400, { error: 'System messages cannot be deleted' });
          if (msg.user_id !== currentUserId && grp.host !== currentUserId) {
            return json(res, 403, { error: 'Only the author or host can delete this message' });
          }
          if (grp.pinned_message_id === msgId) {
            db.prepare('UPDATE groups SET pinned_message_id = NULL WHERE id = ?').run(groupId);
          }
          db.prepare('DELETE FROM messages WHERE id = ?').run(msgId);
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
        }
      }

      // 1-to-1 Direct Messages
      const dmReadMatch = path.match(/^\/api\/dms\/([a-z0-9_-]+)\/read$/i);
      if (dmReadMatch && method === 'POST') {
        const { user } = await requireAuth(req);
        const peerId = dmReadMatch[1];
        db.prepare('UPDATE direct_messages SET read_at = ? WHERE sender_id = ? AND recipient_id = ? AND read_at IS NULL')
          .run(nowTs, peerId, user.id);
        return json(res, 200, attachMeta(getFullState(db, user.id, nowTs)));
      }

      const dmSendMatch = path.match(/^\/api\/dms\/([a-z0-9_-]+)$/i);
      if (dmSendMatch && method === 'POST') {
        const { user: me } = await requireAuth(req);
        const peerId = dmSendMatch[1];
        if (peerId === me.id) return json(res, 400, { error: 'Cannot message yourself' });
        const peer = getUser(db, peerId);
        if (!peer) return json(res, 404, { error: 'User not found' });

        const isBlockedEither = db.prepare(`
          SELECT 1 FROM blocked_users
          WHERE (user_id = ? AND blocked_id = ?) OR (user_id = ? AND blocked_id = ?)
        `).get(me.id, peerId, peerId, me.id);
        if (isBlockedEither) return json(res, 403, { error: 'Cannot message this user' });

        const connected = db.prepare(`
          SELECT 1 FROM friendships WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)
          UNION
          SELECT 1 FROM memberships m1 JOIN memberships m2 ON m1.group_id = m2.group_id WHERE m1.user_id = ? AND m2.user_id = ?
          LIMIT 1
        `).get(me.id, peerId, peerId, me.id, me.id, peerId);
        if (!connected) return json(res, 403, { error: 'Add as a familiar face or share a group to message' });

        const body = await readBody(req);
        const text = String(body.text || '').trim().slice(0, 500);
        if (!text) return json(res, 400, { error: 'Message text is required' });

        db.prepare('INSERT INTO direct_messages (sender_id, recipient_id, text, created_at) VALUES (?, ?, ?, ?)')
          .run(me.id, peerId, text, nowTs);
        broadcast({ type: 'state_changed', dmFrom: me.id, dmTo: peerId });
        return json(res, 201, attachMeta(getFullState(db, me.id, nowTs)));
      }

      const planMatch = path.match(/^\/api\/groups\/([a-z0-9_-]+)\/plans\/(\d+)\/toggle$/i);
      if (planMatch && method === 'POST') {
        const { user } = await requireAuth(req);
        const currentUserId = user.id;
        const [, groupId, msgIdStr] = planMatch;
        const msgId = Number(msgIdStr);
        const msg = db.prepare('SELECT * FROM messages WHERE id = ? AND group_id = ? AND plan_what IS NOT NULL').get(msgId, groupId);
        if (!msg) return json(res, 404, { error: 'Plan not found' });

        const membership = db.prepare('SELECT 1 FROM memberships WHERE group_id = ? AND user_id = ?').get(groupId, currentUserId);
        if (!membership) return json(res, 403, { error: 'Join the group first' });

        const existing = db.prepare('SELECT 1 FROM plan_participants WHERE message_id = ? AND user_id = ?').get(msgId, currentUserId);
        if (existing) {
          db.prepare('DELETE FROM plan_participants WHERE message_id = ? AND user_id = ?').run(msgId, currentUserId);
        } else {
          db.prepare('INSERT INTO plan_participants (message_id, user_id) VALUES (?, ?)').run(msgId, currentUserId);
        }
        broadcast({ type: 'state_changed', groupId });
        return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
      }

      const friendMatch = path.match(/^\/api\/friends\/([a-z0-9_-]+)\/toggle$/i);
      if (friendMatch && method === 'POST') {
        const { user: me } = await requireAuth(req);
        const currentUserId = me.id;
        const targetId = friendMatch[1];
        if (targetId === currentUserId) return json(res, 400, { error: 'Cannot friend yourself' });
        const target = getUser(db, targetId);
        if (!target) return json(res, 404, { error: 'User not found' });

        const existing = db.prepare('SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?').get(currentUserId, targetId);
        if (existing) {
          db.prepare('DELETE FROM friendships WHERE user_id = ? AND friend_id = ?').run(currentUserId, targetId);
        } else {
          db.prepare('INSERT INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)').run(currentUserId, targetId, nowTs);
          createNotification(db, {
            userId: targetId,
            type: 'friend_added',
            title: `${me?.name || 'Someone'} added you as a familiar face`,
            body: 'You can now join each other’s friends-only meetups.',
            link: '#profile'
          });
        }
        broadcast({ type: 'state_changed' });
        return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
      }

      const blockMatch = path.match(/^\/api\/blocks\/([a-z0-9_-]+)\/toggle$/i);
      if (blockMatch && method === 'POST') {
        const { user: me } = await requireAuth(req);
        const currentUserId = me.id;
        const targetId = blockMatch[1];
        if (targetId === currentUserId) return json(res, 400, { error: 'Cannot block yourself' });
        const target = getUser(db, targetId);
        if (!target) return json(res, 404, { error: 'User not found' });

        const existing = db.prepare('SELECT 1 FROM blocked_users WHERE user_id = ? AND blocked_id = ?').get(currentUserId, targetId);
        if (existing) {
          db.prepare('DELETE FROM blocked_users WHERE user_id = ? AND blocked_id = ?').run(currentUserId, targetId);
        } else {
          db.prepare('INSERT INTO blocked_users (user_id, blocked_id, created_at) VALUES (?, ?, ?)').run(currentUserId, targetId, nowTs);
          db.prepare('DELETE FROM friendships WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)').run(currentUserId, targetId, targetId, currentUserId);
        }
        return json(res, 200, attachMeta(getFullState(db, currentUserId, nowTs)));
      }

      if (path === '/api/reports' && method === 'POST') {
        const { user: me } = await requireAuth(req);
        const body = await readBody(req);
        const targetType = body.targetType === 'user' || body.targetType === 'group' ? body.targetType : null;
        const targetId = String(body.targetId || '').trim().slice(0, 64);
        const reason = String(body.reason || '').trim().slice(0, 100);
        const details = String(body.details || '').trim().slice(0, 400);

        if (!targetType || !targetId || !reason) {
          return json(res, 400, { error: 'Report requires targetType, targetId, and reason' });
        }
        if (targetType === 'user') {
          if (targetId === me.id) return json(res, 400, { error: 'Cannot report yourself' });
          if (!getUser(db, targetId)) return json(res, 404, { error: 'User not found' });
        } else {
          const exists = db.prepare('SELECT 1 FROM groups WHERE id = ?').get(targetId);
          if (!exists) return json(res, 404, { error: 'Group not found' });
        }

        const info = db.prepare(`
          INSERT INTO reports (reporter_id, target_type, target_id, reason, details, created_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(me.id, targetType, targetId, reason, details, nowTs);

        return json(res, 201, { ok: true, id: Number(info.lastInsertRowid) });
      }

      if (path === '/api/reset' && method === 'POST') {
        if (!allowDemoReset) {
          return json(res, 403, { error: 'Demo reset is disabled' });
        }
        const { claims } = await requireAuth(req);
        seedDatabase(db);
        const { user } = provisionUserFromAuth0(db, claims);
        broadcast({ type: 'state_changed' });
        return json(res, 200, attachMeta(getFullState(db, user.id, nowTs)));
      }

      // Shareable Open Graph group link (/g/:id)
      const shareMatch = path.match(/^\/g\/([a-z0-9_-]+)$/i);
      if (shareMatch && method === 'GET') {
        const groupId = shareMatch[1];
        const invite = String(url.searchParams.get('invite') || '').trim();
        const row = db.prepare('SELECT * FROM groups WHERE id = ?').get(groupId);
        const validInvite = row && invite && invite === row.invite_token;
        const canPreview = row && (!row.friends_only || validInvite);
        const title = canPreview ? `${row.name} · Common` : 'Common · Weekly small-group meetups';
        const description = canPreview
          ? `${row.desc} — ${row.city || row.area}, ${row.country || 'Germany'} (${row.time})`
          : 'You have been invited to join a small weekly meetup on Common.';
        const hashTarget = row
          ? `/#group-${encodeURIComponent(row.id)}${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`
          : '/#discover';
        const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${escHtml(title)}</title>
  <meta property="og:type" content="website">
  <meta property="og:title" content="${escHtml(title)}">
  <meta property="og:description" content="${escHtml(description)}">
  <meta name="twitter:card" content="summary">
  <meta http-equiv="refresh" content="0;url=${escHtml(hashTarget)}">
</head>
<body>
  <p>Redirecting to <a href="${escHtml(hashTarget)}">${escHtml(title)}</a>…</p>
  <script>location.replace(${JSON.stringify(hashTarget)});</script>
</body>
</html>`;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }

      // Static files
      if (method === 'GET' && !path.startsWith('/api/')) {
        const cleanPath = path === '/' ? '/index.html' : path;
        const fullPath = resolve(PUBLIC_DIR, '.' + cleanPath);
        if (!fullPath.startsWith(PUBLIC_DIR)) {
          res.writeHead(403);
          return res.end('Forbidden');
        }
        try {
          const content = await readFile(fullPath);
          const ext = extname(fullPath);
          res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
          return res.end(content);
        } catch {
          const fallback = await readFile(join(PUBLIC_DIR, 'index.html'));
          res.writeHead(200, { 'Content-Type': MIME_TYPES['.html'] });
          return res.end(fallback);
        }
      }

      return json(res, 404, { error: 'Not found' });
    } catch (err) {
      if (err instanceof AuthError) {
        const hdrs = err.status === 401 ? { 'WWW-Authenticate': 'Bearer realm="common-app"' } : {};
        return json(res, err.status, { error: err.message, code: err.code }, hdrs);
      }
      if (err instanceof HttpError) {
        return json(res, err.status, { error: err.message });
      }
      return json(res, 500, { error: err.message || 'Internal server error' });
    }
  }

  handler.closeSse = () => {
    for (const client of sseClients) {
      try { client.end(); } catch {}
    }
    sseClients.clear();
  };

  return handler;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (typeof process.loadEnvFile === 'function') {
    try {
      process.loadEnvFile(ENV_PATH);
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        console.warn(`Warning: could not load .env: ${err.message}`);
      }
    }
  }
  const authConfig = getAuthConfig(process.env);
  const port = Number(process.env.PORT) || 3456;
  const db = createDb(process.env.COMMON_DB_PATH || DEFAULT_DB_PATH);
  const server = createServer(createApp(db, { authConfig }));
  server.listen(port, '127.0.0.1', () => {
    console.log(`Common running at http://127.0.0.1:${port}`);
    if (authConfig.configured) {
      console.log(`Auth0 configured for tenant ${authConfig.domain}`);
    } else {
      console.log('Auth0 not configured yet — set AUTH0_DOMAIN and AUTH0_CLIENT_ID in .env');
    }
  });
}
