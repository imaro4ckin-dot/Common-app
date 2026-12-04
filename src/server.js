import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAiConcierge } from './ai.js';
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
  deleteUserAccount,
  generateInviteToken,
  getFullState,
  getPublicState,
  getUser,
  getUserByCalendarToken,
  parseJsonArray,
  provisionUserFromAuth0,
  rotateCalendarToken,
  sanitizeAvatarUrl,
  seedDatabase
} from './db.js';
import { generateIcs, generateUserCalendarIcs } from './ics.js';
import { classifyRequest, createRateLimiter } from './ratelimit.js';
import {
  SECURITY_HEADERS,
  buildCsp,
  clientIp,
  hashInlineScripts,
  redactPath,
  sha256Source
} from './security.js';
import { createAvatarStore } from './storage.js';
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

function parseCoord(val, max) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return null;
  const n = Number(val);
  return Number.isFinite(n) && Math.abs(n) <= max ? n : null;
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
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError('Invalid JSON body', 400);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError('JSON body must be an object', 400);
  }
  return parsed;
}

function parseGroupRow(g) {
  return {
    ...g,
    duration: Number(g.duration),
    cost: Number(g.cost),
    size: Number(g.size),
    lat: Number(g.lat),
    lng: Number(g.lng),
    weekly: Boolean(g.weekly),
    friendsOnly: Boolean(g.friends_only),
    lang: parseJsonArray(g.lang, ['English']),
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
  // shortcut: in-memory SSE client set, swap for pub/sub when running >1 instance
  const sseClients = new Set();
  const logger = typeof opts.logger === 'function' ? opts.logger : null;
  const trustProxy = String(env.TRUST_PROXY || '').toLowerCase() === 'true';
  const avatarStore = opts.avatarStore || createAvatarStore({ env });
  const aiConcierge = opts.aiConcierge || createAiConcierge({ env, fetchImpl: opts.fetchImpl });

  const rateCfg = opts.rateLimit === false
    ? null
    : { windowMs: 60_000, read: 300, write: 90, heavy: 20, ...(opts.rateLimit || {}) };
  const limiters = rateCfg
    ? Object.fromEntries(['read', 'write', 'heavy'].map(kind => [
      kind,
      createRateLimiter({ windowMs: rateCfg.windowMs, max: rateCfg[kind], now: getNow })
    ]))
    : null;

  let indexScriptHashes = [];
  try {
    indexScriptHashes = hashInlineScripts(readFileSync(join(PUBLIC_DIR, 'index.html'), 'utf8'));
  } catch {
    // Missing index.html is surfaced by the static handler instead.
  }
  const csp = buildCsp({ authDomain: authConfig.domain, scriptHashes: indexScriptHashes });

  function emitLog(entry) {
    if (!logger) return;
    try {
      logger({ ts: new Date().toISOString(), ...entry });
    } catch {
      // Logging must never break request handling.
    }
  }

  function attachMeta(payload) {
    return {
      ...payload,
      allowDemoReset,
      auth: { configured: authConfig.configured },
      ai: { configured: Boolean(aiConcierge.enabled) }
    };
  }

  async function requireAuth(req) {
    const token = extractBearerToken(req);
    if (!token) {
      throw new AuthError('Authentication required', 401, 'missing_token');
    }
    const claims = await verifier.verifyAccessToken(token);
    const { user } = await provisionUserFromAuth0(db, claims);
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
    const reqId = randomUUID();
    const startedAt = performance.now();
    const ip = clientIp(req, trustProxy);
    const secureTransport = Boolean(req.socket?.encrypted) ||
      (trustProxy && String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https');

    // Security headers, request IDs and structured access logs for every response
    let statusCode = 0;
    const origWriteHead = res.writeHead.bind(res);
    res.writeHead = (code, hdrs = {}) => {
      statusCode = code;
      const isHtml = String(hdrs['Content-Type'] || '').startsWith('text/html');
      const defaults = {
        ...SECURITY_HEADERS,
        'X-Request-Id': reqId,
        ...(secureTransport ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
        ...(isHtml ? { 'Content-Security-Policy': csp } : {}),
        ...(path.startsWith('/api/') ? { 'Cache-Control': 'no-store' } : {})
      };
      return origWriteHead(code, { ...defaults, ...hdrs });
    };
    if (typeof res.end === 'function') {
      const origEnd = res.end;
      let logged = false;
      res.end = function end(...args) {
        if (!logged) {
          logged = true;
          emitLog({
            level: 'info',
            id: reqId,
            method,
            path: redactPath(path),
            status: statusCode,
            ms: Math.round(performance.now() - startedAt),
            ip
          });
        }
        return origEnd.apply(this, args);
      };
    }

    try {
      if (limiters) {
        const kind = classifyRequest(method, path);
        if (kind) {
          for (const bucket of kind === 'heavy' ? ['heavy', 'write'] : [kind]) {
            const verdict = limiters[bucket].hit(`${bucket}:${ip}`);
            if (!verdict.allowed) {
              return json(
                res,
                429,
                { error: 'Too many requests. Please slow down and try again shortly.', code: 'rate_limited' },
                { 'Retry-After': String(verdict.retryAfterSec) }
              );
            }
          }
        }
      }

      if ((path === '/api/health' || path === '/healthz') && method === 'GET') {
        await db.one('SELECT 1 AS ok');
        return json(res, 200, { ok: true, db: 'postgres' });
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
          return json(res, 200, attachMeta(await getPublicState(db, nowTs)));
        }
        return json(res, 200, attachMeta(await getFullState(db, auth.user.id, nowTs)));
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
        const homeLat = parseCoord(body.homeLat, 90)
          ?? (body.area && body.area !== existing.area && preset ? preset[0] : existing.homeLat);
        const homeLng = parseCoord(body.homeLng, 180)
          ?? (body.area && body.area !== existing.area && preset ? preset[1] : existing.homeLng);

        const filteredLangs = Array.isArray(body.languages)
          ? body.languages.filter(l => LANGS.includes(l))
          : [];
        const languages = filteredLangs.length ? filteredLangs : existing.languages;
        const interests = Array.isArray(body.interests)
          ? body.interests.map(i => String(i).trim()).filter(Boolean).slice(0, 12)
          : existing.interests;
        const availability = Array.isArray(body.availability)
          ? body.availability.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6)
          : existing.availability;
        const newHere = typeof body.newHere === 'boolean' ? body.newHere : Boolean(existing.newHere);
        const onboardingCompleted = typeof body.onboardingCompleted === 'boolean'
          ? body.onboardingCompleted
          : Boolean(existing.onboardingCompleted);
        let avatarUrl = existing.avatarUrl || '';
        if (typeof body.avatarUrl === 'string') {
          const clean = sanitizeAvatarUrl(body.avatarUrl);
          if (clean === null) return json(res, 400, { error: 'Avatar must be an https:// image URL or small PNG/JPEG/WebP upload' });
          avatarUrl = clean;
          // Offload uploaded photos to Supabase Storage (CDN) instead of storing base64 in Postgres
          if (avatarStore.enabled && clean.startsWith('data:')) {
            try {
              avatarUrl = await avatarStore.uploadDataUrl(existing.id, clean);
            } catch (err) {
              emitLog({ level: 'warn', id: reqId, msg: `Avatar storage upload failed: ${err.message}` });
            }
          }
        }

        await db.query(
          `UPDATE public.users
           SET name = $1, since = $2, intro = $3, country = $4, city = $5, area = $6,
               home_lat = $7, home_lng = $8, languages = $9::jsonb, interests = $10::jsonb,
               availability = $11::jsonb, new_here = $12, avatar_url = $13, onboarding_completed = $14
           WHERE id = $15`,
          [
            name, since, intro, country, city, area, homeLat, homeLng,
            JSON.stringify(languages), JSON.stringify(interests), JSON.stringify(availability),
            newHere, avatarUrl, onboardingCompleted, existing.id
          ]
        );

        if (existing.avatarUrl && existing.avatarUrl !== avatarUrl) {
          await avatarStore.remove(existing.avatarUrl).catch(() => false);
        }

        broadcast({ type: 'state_changed' });
        return json(res, 200, attachMeta(await getFullState(db, existing.id, nowTs)));
      }

      if (path === '/api/me' && method === 'DELETE') {
        const { user } = await requireAuth(req);
        const result = await deleteUserAccount(db, user.id);
        if (result?.avatarUrl) {
          await avatarStore.remove(result.avatarUrl).catch(() => false);
        }
        broadcast({ type: 'state_changed' });
        return json(res, 200, { deleted: true });
      }

      if (path === '/api/me/calendar-token/rotate' && method === 'POST') {
        const { user } = await requireAuth(req);
        await rotateCalendarToken(db, user.id);
        return json(res, 200, attachMeta(await getFullState(db, user.id, nowTs)));
      }

      if (path === '/api/notifications/read' && method === 'POST') {
        const { user } = await requireAuth(req);
        await db.query('UPDATE public.notifications SET read = TRUE WHERE user_id = $1', [user.id]);
        return json(res, 200, attachMeta(await getFullState(db, user.id, nowTs)));
      }

      if (path === '/api/ai/concierge' && method === 'POST') {
        const body = await readBody(req);
        const query = typeof body.query === 'string' ? body.query.trim().slice(0, 240) : '';
        if (!query) {
          return json(res, 400, { error: 'Tell us what kind of group you are looking for.' });
        }
        const country = typeof body.country === 'string' ? body.country.trim().slice(0, 60) : '';
        const city = typeof body.city === 'string' ? body.city.trim().slice(0, 60) : '';
        const auth = await optionalAuth(req);
        let groups;
        let me = null;
        if (auth) {
          const full = await getFullState(db, auth.user.id, nowTs);
          groups = full.groups;
          me = full.me;
        } else {
          const pub = await getPublicState(db, nowTs);
          groups = pub.groups;
        }
        const result = await aiConcierge.recommend({ query, groups, me, country, city });
        return json(res, 200, result);
      }

      // Personal calendar subscription feed (.ics) authenticated by per-user calendar token
      const tokenCalMatch = path.match(/^\/api\/calendar\/([a-z0-9_-]{16,128})\.ics$/i);
      if (tokenCalMatch && method === 'GET') {
        const user = await getUserByCalendarToken(db, tokenCalMatch[1]);
        if (!user) return json(res, 404, { error: 'Calendar feed not found' });

        const full = await getFullState(db, user.id, nowTs);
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
        const weekly = body.weekly !== false;
        const desc = String(body.desc || '').trim().slice(0, 200) || 'A small group, a shared interest and a reason to meet again.';
        const spot = String(body.spot || '').trim().slice(0, 90) || "I'll wave when you arrive";
        const tips = String(body.tips || '').trim().slice(0, 200);
        const icebreaker = String(body.icebreaker || '').trim().slice(0, 140);
        const rawLangs = Array.isArray(body.lang) ? body.lang.filter(l => LANGS.includes(l)) : [];
        const lang = rawLangs.length ? rawLangs : ['English'];
        const langLevel = LANG_LEVELS[body.langLevel] ? body.langLevel : 'all';
        const cost = Number.isFinite(Number(body.cost)) ? Math.max(0, Math.min(100000, Math.round(Number(body.cost)))) : 0;
        const size = Math.max(3, Math.min(12, Number(body.size) || 6));
        const friendsOnly = Boolean(body.friendsOnly);
        const jitter = 0.0015;
        const lat = parseCoord(body.lat, 90) ?? aLat + (Math.random() - 0.5) * jitter;
        const lng = parseCoord(body.lng, 180) ?? aLng + (Math.random() - 0.5) * jitter;

        await db.transaction(async tx => {
          await tx.query(
            `INSERT INTO public.groups (
              id, name, cat, date, time, duration, weekly, "desc", place, area, city, country,
              currency, timezone, spot, tips, icebreaker, lang, lang_level, cost, size,
              host, co_host, friends_only, lat, lng, paused_until, invite_token, pinned_message_id, created_at
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
              $13, $14, $15, $16, $17, $18::jsonb, $19, $20, $21,
              $22, NULL, $23, $24, $25, NULL, $26, NULL, $27
            )`,
            [
              id, name, cat, date, time, duration, weekly, desc, place, area, city, country,
              currency, timezone, spot, tips, icebreaker, JSON.stringify(lang), langLevel, cost, size,
              currentUserId, friendsOnly, lat, lng, inviteToken, nowTs
            ]
          );

          await tx.query(
            'INSERT INTO public.memberships (group_id, user_id, rsvp, joined_at) VALUES ($1, $2, $3, $4)',
            [id, currentUserId, 'going', nowTs]
          );
          await tx.query(
            `INSERT INTO public.session_attendance (group_id, user_id, session_date, rsvp, arrived_at, arrival_note, welcome_buddy)
             VALUES ($1, $2, $3, 'going', NULL, '', TRUE)`,
            [id, currentUserId, date]
          );
          await tx.query(
            'INSERT INTO public.messages (group_id, user_id, sys, text, created_at) VALUES ($1, NULL, TRUE, $2, $3)',
            [id, 'Group started. Say hello when the first person joins.', nowTs]
          );
        });

        if (typeof body.spinoffFrom === 'string' && body.spinoffFrom.trim()) {
          const sourceId = body.spinoffFrom.trim();
          const sourceGroup = await db.one('SELECT name FROM public.groups WHERE id = $1', [sourceId]);
          const peers = await db.all(
            'SELECT user_id FROM public.waitlist WHERE group_id = $1 AND user_id != $2',
            [sourceId, currentUserId]
          );
          for (const peer of peers) {
            await createNotification(db, {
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
        return json(res, 201, { id, state: attachMeta(await getFullState(db, currentUserId, nowTs)) });
      }

      if (path === '/api/wishlist' && method === 'POST') {
        const { user } = await requireAuth(req);
        const currentUserId = user.id;
        const body = await readBody(req);
        const cat = String(body.cat || '').trim();
        const area = String(body.area || '').trim() || 'any';
        if (!CATS[cat]) return json(res, 400, { error: 'Invalid category' });

        const existing = await db.one(
          'SELECT 1 FROM public.wishlist WHERE user_id = $1 AND cat = $2 AND area = $3',
          [currentUserId, cat, area]
        );
        if (existing) {
          await db.query(
            'DELETE FROM public.wishlist WHERE user_id = $1 AND cat = $2 AND area = $3',
            [currentUserId, cat, area]
          );
        } else {
          await db.query(
            'INSERT INTO public.wishlist (user_id, cat, area, created_at) VALUES ($1, $2, $3, $4)',
            [currentUserId, cat, area, nowTs]
          );
        }
        broadcast({ type: 'state_changed' });
        return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
      }

      // Host/Co-host group details patch
      const groupPatchMatch = path.match(/^\/api\/groups\/([a-z0-9_-]+)$/i);
      if (groupPatchMatch && method === 'PATCH') {
        const { user } = await requireAuth(req);
        const currentUserId = user.id;
        const groupId = groupPatchMatch[1];
        const group = await db.one('SELECT * FROM public.groups WHERE id = $1', [groupId]);
        if (!group) return json(res, 404, { error: 'Group not found' });
        if (group.host !== currentUserId && group.co_host !== currentUserId) {
          return json(res, 403, { error: 'Only host or co-host can update group details' });
        }

        const body = await readBody(req);

        const icebreaker = typeof body.icebreaker === 'string' ? body.icebreaker.trim().slice(0, 140) : group.icebreaker;
        const tips = typeof body.tips === 'string' ? body.tips.trim().slice(0, 200) : group.tips;
        const spot = typeof body.spot === 'string' && body.spot.trim() ? body.spot.trim().slice(0, 90) : group.spot;
        let coHost = group.co_host;
        if (body.coHost === null || body.coHost === '') {
          coHost = null;
        } else if (typeof body.coHost === 'string' && body.coHost !== group.host) {
          const isMem = await db.one(
            'SELECT 1 FROM public.memberships WHERE group_id = $1 AND user_id = $2',
            [groupId, body.coHost]
          );
          if (!isMem) return json(res, 400, { error: 'Co-host must be a current member' });
          coHost = body.coHost;
        }

        let name = group.name;
        let desc = group.desc;
        let place = group.place;
        let area = group.area;
        let city = group.city;
        let country = group.country || 'Germany';
        let currency = group.currency || 'EUR';
        let timezone = group.timezone || 'Europe/Berlin';
        let date = group.date;
        let time = group.time;
        let duration = Number(group.duration);
        let weekly = Boolean(group.weekly);
        let lang = parseJsonArray(group.lang, ['English']);
        let langLevel = group.lang_level;
        let cost = Number(group.cost);
        let size = Number(group.size);
        let friendsOnly = Boolean(group.friends_only);
        let lat = Number(group.lat);
        let lng = Number(group.lng);

        if (group.host === currentUserId && body.name !== undefined) {
          const cntRow = await db.one('SELECT COUNT(*)::int AS c FROM public.memberships WHERE group_id = $1', [groupId]);
          const memberCount = Number(cntRow?.c || 0);
          if (typeof body.name === 'string' && body.name.trim()) name = body.name.trim().slice(0, 60);
          if (typeof body.desc === 'string') desc = body.desc.trim().slice(0, 200);
          if (typeof body.place === 'string' && body.place.trim()) place = body.place.trim().slice(0, 60);
          if (typeof body.area === 'string' && body.area.trim()) area = body.area.trim().slice(0, 60);
          if (typeof body.city === 'string' && body.city.trim()) city = body.city.trim().slice(0, 60);
          if (typeof body.country === 'string' && body.country.trim()) country = normalizeCountryName(body.country, country);
          if (typeof body.currency === 'string' && body.currency.trim()) currency = normalizeCurrency(body.currency, currency);
          if (typeof body.timezone === 'string' && body.timezone.trim()) timezone = normalizeTimezone(body.timezone, timezone);
          if (typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date.trim())) date = body.date.trim();
          if (typeof body.time === 'string' && /^\d{2}:\d{2}$/.test(body.time.trim())) time = body.time.trim();
          if (Number.isFinite(body.duration)) duration = Math.max(15, Math.min(360, Math.round(body.duration)));
          if (typeof body.weekly === 'boolean') weekly = body.weekly;
          if (Array.isArray(body.lang)) {
            const validLangs = body.lang.filter(l => LANGS.includes(l));
            if (validLangs.length) lang = validLangs;
          }
          if (typeof body.langLevel === 'string' && LANG_LEVELS[body.langLevel]) langLevel = body.langLevel;
          if (Number.isFinite(body.cost)) cost = Math.max(0, Math.min(100000, Math.round(body.cost)));
          if (Number.isFinite(body.size)) size = Math.max(3, memberCount, Math.min(20, Math.round(body.size)));
          if (typeof body.friendsOnly === 'boolean') friendsOnly = body.friendsOnly;
          const nextLat = parseCoord(body.lat, 90);
          const nextLng = parseCoord(body.lng, 180);
          if (nextLat !== null && nextLng !== null) { lat = nextLat; lng = nextLng; }
        }

        await db.query(
          `UPDATE public.groups SET
            name = $1, "desc" = $2, place = $3, area = $4, city = $5, country = $6,
            currency = $7, timezone = $8, date = $9, time = $10, duration = $11, weekly = $12,
            lang = $13::jsonb, lang_level = $14, cost = $15, size = $16, friends_only = $17,
            lat = $18, lng = $19, icebreaker = $20, tips = $21, spot = $22, co_host = $23
           WHERE id = $24`,
          [
            name, desc, place, area, city, country, currency, timezone, date, time, duration, weekly,
            JSON.stringify(lang), langLevel, cost, size, friendsOnly, lat, lng,
            icebreaker, tips, spot, coHost, groupId
          ]
        );
        broadcast({ type: 'state_changed', groupId });
        return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
      }

      const groupMatch = path.match(/^\/api\/groups\/([a-z0-9_-]+)\/(join|leave|rsvp|messages|calendar\.ics|arrive|welcome-buddy|waitlist|rate|pause|transfer|kick|delete)$/i);
      if (groupMatch) {
        const [, groupId, action] = groupMatch;
        const groupRow = await db.one('SELECT * FROM public.groups WHERE id = $1', [groupId]);
        if (!groupRow) return json(res, 404, { error: 'Group not found' });
        const group = parseGroupRow(groupRow);
        const sessDate = ymd(nextSessionDate(group, nowTs, false));

        if (action === 'calendar.ics' && method === 'GET') {
          let calUser = null;
          const tokenParam = url.searchParams.get('token');
          if (tokenParam) {
            calUser = await getUserByCalendarToken(db, tokenParam);
          } else {
            const auth = await optionalAuth(req);
            calUser = auth?.user || null;
          }

          const isMember = calUser
            ? Boolean(await db.one('SELECT 1 FROM public.memberships WHERE group_id = $1 AND user_id = $2', [groupId, calUser.id]))
            : false;

          if (group.friendsOnly) {
            const isFriendOfHost = calUser
              ? Boolean(await db.one('SELECT 1 FROM public.friendships WHERE user_id = $1 AND friend_id = $2', [calUser.id, group.host]))
              : false;
            if (!calUser || (!isMember && group.host !== calUser.id && group.coHost !== calUser.id && !isFriendOfHost)) {
              return json(res, 403, { error: 'This calendar invite is for group members only' });
            }
          }

          const skippedRows = calUser && isMember
            ? await db.all(
                `SELECT session_date FROM public.session_attendance
                 WHERE group_id = $1 AND user_id = $2 AND rsvp = 'skip'`,
                [groupId, calUser.id]
              )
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
          const { alreadyMember } = await db.transaction(async tx => {
            const locked = await tx.one(
              'SELECT id, size, host, co_host, friends_only, invite_token FROM public.groups WHERE id = $1 FOR UPDATE',
              [groupId]
            );
            if (!locked) throw new HttpError('Group not found', 404);
            const members = (await tx.all('SELECT user_id FROM public.memberships WHERE group_id = $1', [groupId])).map(r => r.user_id);
            if (members.includes(currentUserId)) return { alreadyMember: true };
            if (locked.friends_only && locked.host !== currentUserId && locked.co_host !== currentUserId) {
              const isFriendOfHost = await tx.one(
                'SELECT 1 FROM public.friendships WHERE user_id = $1 AND friend_id = $2',
                [currentUserId, locked.host]
              );
              const hasValidInvite = typeof body.inviteToken === 'string' && body.inviteToken.trim() && body.inviteToken.trim() === locked.invite_token;
              if (!isFriendOfHost && !hasValidInvite) throw new HttpError('This group is friends-only', 403);
            }
            if (members.length >= Number(locked.size)) throw new HttpError('This group is full', 409);

            await tx.query(
              'INSERT INTO public.memberships (group_id, user_id, rsvp, joined_at) VALUES ($1, $2, NULL, $3)',
              [groupId, currentUserId, nowTs]
            );
            await tx.query('DELETE FROM public.waitlist WHERE group_id = $1 AND user_id = $2', [groupId, currentUserId]);
            return { alreadyMember: false };
          });
          if (!alreadyMember) broadcast({ type: 'state_changed', groupId });
          return json(res, 200, { ...attachMeta(await getFullState(db, currentUserId, nowTs)), ...(alreadyMember ? {} : { showIntro: true }) });
        }

        if (action === 'leave' && method === 'POST') {
          const removedMember = await db.transaction(async tx => {
            const locked = await tx.one(
              'SELECT id, name, size, host, co_host FROM public.groups WHERE id = $1 FOR UPDATE',
              [groupId]
            );
            if (!locked) throw new HttpError('Group not found', 404);
            if (locked.host === currentUserId) throw new HttpError('Hosts cannot leave their own group', 400);

            const removed = await tx.query(
              'DELETE FROM public.memberships WHERE group_id = $1 AND user_id = $2',
              [groupId, currentUserId]
            );
            if (removed.rowCount === 0) return false;

            await tx.query(
              'DELETE FROM public.session_attendance WHERE group_id = $1 AND user_id = $2 AND session_date >= $3',
              [groupId, currentUserId, sessDate]
            );
            if (locked.co_host === currentUserId) {
              await tx.query('UPDATE public.groups SET co_host = NULL WHERE id = $1', [groupId]);
            }
            await tx.query(
              `DELETE FROM public.plan_participants
               WHERE user_id = $1 AND message_id IN (SELECT id FROM public.messages WHERE group_id = $2)`,
              [currentUserId, groupId]
            );

            const cntRow = await tx.one('SELECT COUNT(*)::int AS c FROM public.memberships WHERE group_id = $1', [groupId]);
            if (Number(cntRow?.c || 0) < Number(locked.size)) {
              const next = await tx.one(
                'SELECT user_id FROM public.waitlist WHERE group_id = $1 ORDER BY joined_at ASC LIMIT 1',
                [groupId]
              );
              if (next) {
                await tx.query(
                  'INSERT INTO public.memberships (group_id, user_id, rsvp, joined_at) VALUES ($1, $2, NULL, $3)',
                  [groupId, next.user_id, nowTs]
                );
                await tx.query('DELETE FROM public.waitlist WHERE group_id = $1 AND user_id = $2', [groupId, next.user_id]);
                const promotedUser = await tx.one('SELECT name FROM public.users WHERE id = $1', [next.user_id]);
                await tx.query(
                  'INSERT INTO public.messages (group_id, user_id, sys, text, created_at) VALUES ($1, NULL, TRUE, $2, $3)',
                  [groupId, `${promotedUser?.name || 'Someone'} joined from the waitlist.`, nowTs]
                );
                await createNotification(tx, {
                  userId: next.user_id,
                  type: 'waitlist_promoted',
                  groupId,
                  title: `Spot opened in ${locked.name}!`,
                  body: `You moved off the waitlist and are now in the group. Tap Going or Skip for ${sessDate}.`,
                  link: `#group-${groupId}`
                });
              }
            }
            return true;
          });

          if (removedMember) broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'rsvp' && method === 'POST') {
          const body = await readBody(req);
          if (body.status !== 'going' && body.status !== 'skip') {
            return json(res, 400, { error: 'Invalid RSVP status' });
          }
          const membership = await db.one(
            'SELECT 1 FROM public.memberships WHERE group_id = $1 AND user_id = $2',
            [groupId, currentUserId]
          );
          if (!membership) return json(res, 403, { error: 'Join the group before RSVPing' });

          await db.query(
            'UPDATE public.memberships SET rsvp = $1 WHERE group_id = $2 AND user_id = $3',
            [body.status, groupId, currentUserId]
          );
          await db.query(
            `INSERT INTO public.session_attendance (group_id, user_id, session_date, rsvp, arrived_at, arrival_note, welcome_buddy)
             VALUES ($1, $2, $3, $4, NULL, '', FALSE)
             ON CONFLICT (group_id, user_id, session_date) DO UPDATE SET rsvp = EXCLUDED.rsvp`,
            [groupId, currentUserId, sessDate, body.status]
          );

          let milestone = null;
          if (body.status === 'going') {
            const cntRow = await db.one(
              `SELECT COUNT(DISTINCT group_id || ':' || session_date)::int AS c
               FROM public.session_attendance
               WHERE user_id = $1 AND (rsvp = 'going' OR arrived_at IS NOT NULL)`,
              [currentUserId]
            );
            const distinctAtt = Number(cntRow?.c || 0);
            if ([4, 10, 20, 50].includes(distinctAtt)) milestone = distinctAtt;
          }

          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, { ...attachMeta(await getFullState(db, currentUserId, nowTs)), milestone });
        }

        if (action === 'arrive' && method === 'POST') {
          const membership = await db.one(
            'SELECT 1 FROM public.memberships WHERE group_id = $1 AND user_id = $2',
            [groupId, currentUserId]
          );
          if (!membership) return json(res, 403, { error: 'Join the group first' });

          const body = await readBody(req);
          const noteProvided = typeof body.note === 'string';
          const cleanNote = noteProvided ? body.note.trim().slice(0, 80) : null;
          const existing = await db.one(
            `SELECT arrived_at, arrival_note FROM public.session_attendance
             WHERE group_id = $1 AND user_id = $2 AND session_date = $3`,
            [groupId, currentUserId, sessDate]
          );

          const isArrived = Boolean(existing?.arrived_at);
          if (body.noteOnly && isArrived) {
            await db.query(
              `UPDATE public.session_attendance SET arrival_note = $1
               WHERE group_id = $2 AND user_id = $3 AND session_date = $4`,
              [cleanNote || '', groupId, currentUserId, sessDate]
            );
          } else {
            const nextArrivedAt = isArrived ? null : nowTs;
            const nextNote = nextArrivedAt ? (cleanNote ?? existing?.arrival_note ?? '') : '';
            await db.query(
              `INSERT INTO public.session_attendance (group_id, user_id, session_date, rsvp, arrived_at, arrival_note, welcome_buddy)
               VALUES ($1, $2, $3, 'going', $4, $5, FALSE)
               ON CONFLICT (group_id, user_id, session_date) DO UPDATE SET
                 arrived_at = EXCLUDED.arrived_at,
                 arrival_note = EXCLUDED.arrival_note,
                 rsvp = COALESCE(public.session_attendance.rsvp, 'going')`,
              [groupId, currentUserId, sessDate, nextArrivedAt, nextNote]
            );
          }

          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'welcome-buddy' && method === 'POST') {
          const membership = await db.one(
            'SELECT 1 FROM public.memberships WHERE group_id = $1 AND user_id = $2',
            [groupId, currentUserId]
          );
          if (!membership) return json(res, 403, { error: 'Join the group first' });

          const existing = await db.one(
            `SELECT welcome_buddy FROM public.session_attendance
             WHERE group_id = $1 AND user_id = $2 AND session_date = $3`,
            [groupId, currentUserId, sessDate]
          );

          const nextBuddy = !existing?.welcome_buddy;
          await db.query(
            `INSERT INTO public.session_attendance (group_id, user_id, session_date, rsvp, arrived_at, arrival_note, welcome_buddy)
             VALUES ($1, $2, $3, 'going', NULL, '', $4)
             ON CONFLICT (group_id, user_id, session_date) DO UPDATE SET welcome_buddy = EXCLUDED.welcome_buddy`,
            [groupId, currentUserId, sessDate, nextBuddy]
          );

          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'messages' && method === 'POST') {
          const membership = await db.one(
            'SELECT 1 FROM public.memberships WHERE group_id = $1 AND user_id = $2',
            [groupId, currentUserId]
          );
          if (!membership) return json(res, 403, { error: 'Join the group to post in chat' });

          const body = await readBody(req);
          if (body.plan && typeof body.plan === 'object') {
            const what = String(body.plan.what || '').trim().slice(0, 80);
            const whenTxt = String(body.plan.when || '').trim().slice(0, 40);
            if (!what || !whenTxt) return json(res, 400, { error: 'Plan requires what and when' });

            const inserted = await db.one(
              `INSERT INTO public.messages (group_id, user_id, sys, plan_what, plan_when, created_at)
               VALUES ($1, $2, FALSE, $3, $4, $5) RETURNING id`,
              [groupId, currentUserId, what, whenTxt, nowTs]
            );
            await db.query(
              'INSERT INTO public.plan_participants (message_id, user_id) VALUES ($1, $2)',
              [Number(inserted.id), currentUserId]
            );
            broadcast({ type: 'state_changed', groupId });
            return json(res, 201, attachMeta(await getFullState(db, currentUserId, nowTs)));
          }

          const text = String(body.text || '').trim().slice(0, 400);
          if (!text) return json(res, 400, { error: 'Message text is required' });
          await db.query(
            'INSERT INTO public.messages (group_id, user_id, sys, text, created_at) VALUES ($1, $2, FALSE, $3, $4)',
            [groupId, currentUserId, text, nowTs]
          );
          broadcast({ type: 'state_changed', groupId });
          return json(res, 201, attachMeta(await getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'waitlist' && method === 'POST') {
          const membership = await db.one(
            'SELECT 1 FROM public.memberships WHERE group_id = $1 AND user_id = $2',
            [groupId, currentUserId]
          );
          if (membership) return json(res, 400, { error: 'You are already a member of this group' });

          const existing = await db.one(
            'SELECT 1 FROM public.waitlist WHERE group_id = $1 AND user_id = $2',
            [groupId, currentUserId]
          );
          if (existing) {
            await db.query('DELETE FROM public.waitlist WHERE group_id = $1 AND user_id = $2', [groupId, currentUserId]);
          } else {
            if (group.friendsOnly && group.host !== currentUserId && group.coHost !== currentUserId) {
              const isFriendOfHost = await db.one(
                'SELECT 1 FROM public.friendships WHERE user_id = $1 AND friend_id = $2',
                [currentUserId, group.host]
              );
              if (!isFriendOfHost) return json(res, 403, { error: 'This group is friends-only' });
            }
            const cntRow = await db.one('SELECT COUNT(*)::int AS c FROM public.memberships WHERE group_id = $1', [groupId]);
            if (Number(cntRow?.c || 0) < group.size) {
              return json(res, 400, { error: 'Group is not full — you can join directly' });
            }
            await db.query(
              'INSERT INTO public.waitlist (group_id, user_id, joined_at) VALUES ($1, $2, $3)',
              [groupId, currentUserId, nowTs]
            );
          }
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'rate' && method === 'POST') {
          const membership = await db.one(
            'SELECT 1 FROM public.memberships WHERE group_id = $1 AND user_id = $2',
            [groupId, currentUserId]
          );
          if (!membership) return json(res, 403, { error: 'You are not a member of this group' });

          const body = await readBody(req);
          if (body.rating !== 1 && body.rating !== -1) return json(res, 400, { error: 'Rating must be 1 or -1' });

          if (!isInRatingWindow(group, nowTs)) {
            return json(res, 400, { error: 'Rating only allowed within 6 hours after the meetup ends' });
          }

          const lastSess = lastSessionDate(group, nowTs);
          const endTs = lastSess.getTime() + group.duration * 60000;
          const weekTs = getMondayTs(endTs);
          await db.query(
            `INSERT INTO public.meetup_ratings (group_id, user_id, week_ts, rating)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (group_id, user_id, week_ts) DO UPDATE SET rating = EXCLUDED.rating`,
            [groupId, currentUserId, weekTs, body.rating]
          );

          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'pause' && method === 'POST') {
          if (group.host !== currentUserId && group.coHost !== currentUserId) {
            return json(res, 403, { error: 'Only the host can pause the group' });
          }
          const isPaused = group.pausedUntil && new Date(group.pausedUntil) > new Date(nowTs);
          if (isPaused) {
            await db.query('UPDATE public.groups SET paused_until = NULL WHERE id = $1', [groupId]);
          } else {
            const twoWeeks = new Date(nowTs);
            twoWeeks.setDate(twoWeeks.getDate() + 14);
            await db.query('UPDATE public.groups SET paused_until = $1 WHERE id = $2', [ymd(twoWeeks), groupId]);
          }
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'transfer' && method === 'POST') {
          if (group.host !== currentUserId) return json(res, 403, { error: 'Only the host can transfer hosting' });
          const body = await readBody(req);
          const newHostId = String(body.newHost || '').trim();
          if (!newHostId) return json(res, 400, { error: 'newHost is required' });
          const isMemberCheck = await db.one(
            'SELECT 1 FROM public.memberships WHERE group_id = $1 AND user_id = $2',
            [groupId, newHostId]
          );
          if (!isMemberCheck) return json(res, 400, { error: 'New host must be a current member' });
          const targetUser = await db.one('SELECT name FROM public.users WHERE id = $1', [newHostId]);
          if (!targetUser) return json(res, 404, { error: 'User not found' });

          await db.query(
            'UPDATE public.groups SET host = $1, co_host = CASE WHEN co_host = $2 THEN NULL ELSE co_host END WHERE id = $3',
            [newHostId, newHostId, groupId]
          );
          await db.query(
            'INSERT INTO public.messages (group_id, user_id, sys, text, created_at) VALUES ($1, NULL, TRUE, $2, $3)',
            [groupId, `${targetUser.name} is now hosting the group.`, nowTs]
          );
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'kick' && method === 'POST') {
          if (group.host !== currentUserId) return json(res, 403, { error: 'Only the host can remove members' });
          const body = await readBody(req);
          const targetId = String(body.userId || '').trim();
          if (!targetId) return json(res, 400, { error: 'userId is required' });
          if (targetId === group.host) return json(res, 400, { error: 'Cannot remove the host' });

          await db.transaction(async tx => {
            const locked = await tx.one('SELECT host, co_host FROM public.groups WHERE id = $1 FOR UPDATE', [groupId]);
            if (!locked) throw new HttpError('Group not found', 404);
            if (locked.host !== currentUserId) throw new HttpError('Only the host can remove members', 403);
            if (targetId === locked.host) throw new HttpError('Cannot remove the host', 400);

            const removed = await tx.query(
              'DELETE FROM public.memberships WHERE group_id = $1 AND user_id = $2',
              [groupId, targetId]
            );
            if (removed.rowCount === 0) throw new HttpError('User is not a member', 400);

            if (locked.co_host === targetId) {
              await tx.query('UPDATE public.groups SET co_host = NULL WHERE id = $1', [groupId]);
            }
            await tx.query(
              'DELETE FROM public.session_attendance WHERE group_id = $1 AND user_id = $2 AND session_date >= $3',
              [groupId, targetId, sessDate]
            );
            await tx.query(
              `DELETE FROM public.plan_participants
               WHERE user_id = $1 AND message_id IN (SELECT id FROM public.messages WHERE group_id = $2)`,
              [targetId, groupId]
            );
            const kicked = await tx.one('SELECT name FROM public.users WHERE id = $1', [targetId]);
            await tx.query(
              'INSERT INTO public.messages (group_id, user_id, sys, text, created_at) VALUES ($1, NULL, TRUE, $2, $3)',
              [groupId, `${kicked?.name || 'A member'} left the group.`, nowTs]
            );
          });
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
        }

        if (action === 'delete' && method === 'POST') {
          if (group.host !== currentUserId) return json(res, 403, { error: 'Only the host can delete the group' });
          await db.query('DELETE FROM public.groups WHERE id = $1', [groupId]);
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
        }
      }

      // Invite preview & token rotation
      const invitePreviewMatch = path.match(/^\/api\/groups\/([a-z0-9_-]+)\/invite$/i);
      if (invitePreviewMatch && method === 'GET') {
        const groupId = invitePreviewMatch[1];
        const token = String(url.searchParams.get('token') || '').trim();
        const row = await db.one('SELECT * FROM public.groups WHERE id = $1', [groupId]);
        if (!row) return json(res, 404, { error: 'Group not found' });
        if (row.friends_only && (!token || token !== row.invite_token)) {
          return json(res, 403, { error: 'Invalid or expired invite link' });
        }
        const [hostRow, cntRow] = await Promise.all([
          db.one('SELECT name FROM public.users WHERE id = $1', [row.host]),
          db.one('SELECT COUNT(*)::int AS c FROM public.memberships WHERE group_id = $1', [groupId])
        ]);
        return json(res, 200, {
          valid: true,
          group: {
            id: row.id,
            name: row.name,
            cat: row.cat,
            desc: row.desc,
            date: row.date,
            time: row.time,
            duration: Number(row.duration),
            weekly: Boolean(row.weekly),
            place: row.place,
            area: row.area,
            city: row.city || 'Heidelberg',
            country: row.country || 'Germany',
            currency: row.currency || 'EUR',
            timezone: row.timezone || 'Europe/Berlin',
            lang: parseJsonArray(row.lang, ['English']),
            langLevel: row.lang_level || 'all',
            cost: Number(row.cost),
            size: Number(row.size),
            friendsOnly: Boolean(row.friends_only),
            membersCount: Number(cntRow?.c || 0),
            hostName: hostRow?.name || 'Host'
          }
        });
      }

      const inviteRotateMatch = path.match(/^\/api\/groups\/([a-z0-9_-]+)\/invite\/rotate$/i);
      if (inviteRotateMatch && method === 'POST') {
        const { user } = await requireAuth(req);
        const groupId = inviteRotateMatch[1];
        const row = await db.one('SELECT host FROM public.groups WHERE id = $1', [groupId]);
        if (!row) return json(res, 404, { error: 'Group not found' });
        if (row.host !== user.id) return json(res, 403, { error: 'Only the host can reset the invite link' });
        await db.query('UPDATE public.groups SET invite_token = $1 WHERE id = $2', [generateInviteToken(), groupId]);
        broadcast({ type: 'state_changed', groupId });
        return json(res, 200, attachMeta(await getFullState(db, user.id, nowTs)));
      }

      // Chat message reactions, edit, delete & pin
      const msgActionMatch = path.match(/^\/api\/groups\/([a-z0-9_-]+)\/messages\/(\d+)(?:\/(react|pin))?$/i);
      if (msgActionMatch) {
        const { user } = await requireAuth(req);
        const currentUserId = user.id;
        const [, groupId, msgIdStr, subAction] = msgActionMatch;
        const msgId = Number(msgIdStr);
        const grp = await db.one('SELECT host, co_host, pinned_message_id FROM public.groups WHERE id = $1', [groupId]);
        if (!grp) return json(res, 404, { error: 'Group not found' });
        const membership = await db.one(
          'SELECT 1 FROM public.memberships WHERE group_id = $1 AND user_id = $2',
          [groupId, currentUserId]
        );
        if (!membership) return json(res, 403, { error: 'Join the group first' });
        const msg = await db.one('SELECT * FROM public.messages WHERE id = $1 AND group_id = $2', [msgId, groupId]);
        if (!msg) return json(res, 404, { error: 'Message not found' });

        if (subAction === 'react' && method === 'POST') {
          if (msg.sys) return json(res, 400, { error: 'Cannot react to system messages' });
          const body = await readBody(req);
          const emoji = String(body.emoji || '').trim();
          if (!ALLOWED_REACTIONS.has(emoji)) return json(res, 400, { error: 'Unsupported reaction' });
          const existing = await db.one(
            'SELECT 1 FROM public.message_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3',
            [msgId, currentUserId, emoji]
          );
          if (existing) {
            await db.query(
              'DELETE FROM public.message_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3',
              [msgId, currentUserId, emoji]
            );
          } else {
            await db.query(
              'INSERT INTO public.message_reactions (message_id, user_id, emoji) VALUES ($1, $2, $3)',
              [msgId, currentUserId, emoji]
            );
          }
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
        }

        if (subAction === 'pin' && method === 'POST') {
          if (grp.host !== currentUserId && grp.co_host !== currentUserId) {
            return json(res, 403, { error: 'Only host or co-host can pin messages' });
          }
          if (msg.sys) return json(res, 400, { error: 'Cannot pin system messages' });
          const nextPinned = Number(grp.pinned_message_id) === msgId ? null : msgId;
          await db.query('UPDATE public.groups SET pinned_message_id = $1 WHERE id = $2', [nextPinned, groupId]);
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
        }

        if (!subAction && method === 'PATCH') {
          if (msg.sys || msg.plan_what) return json(res, 400, { error: 'Only text messages can be edited' });
          if (msg.user_id !== currentUserId) return json(res, 403, { error: 'You can only edit your own messages' });
          const body = await readBody(req);
          const text = String(body.text || '').trim().slice(0, 400);
          if (!text) return json(res, 400, { error: 'Message text is required' });
          await db.query('UPDATE public.messages SET text = $1, edited_at = $2 WHERE id = $3', [text, nowTs, msgId]);
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
        }

        if (!subAction && method === 'DELETE') {
          if (msg.sys) return json(res, 400, { error: 'System messages cannot be deleted' });
          if (msg.user_id !== currentUserId && grp.host !== currentUserId) {
            return json(res, 403, { error: 'Only the author or host can delete this message' });
          }
          if (Number(grp.pinned_message_id) === msgId) {
            await db.query('UPDATE public.groups SET pinned_message_id = NULL WHERE id = $1', [groupId]);
          }
          await db.query('DELETE FROM public.messages WHERE id = $1', [msgId]);
          broadcast({ type: 'state_changed', groupId });
          return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
        }
      }

      // 1-to-1 Direct Messages
      const dmReadMatch = path.match(/^\/api\/dms\/([a-z0-9_-]+)\/read$/i);
      if (dmReadMatch && method === 'POST') {
        const { user } = await requireAuth(req);
        const peerId = dmReadMatch[1];
        await db.query(
          'UPDATE public.direct_messages SET read_at = $1 WHERE sender_id = $2 AND recipient_id = $3 AND read_at IS NULL',
          [nowTs, peerId, user.id]
        );
        return json(res, 200, attachMeta(await getFullState(db, user.id, nowTs)));
      }

      const dmSendMatch = path.match(/^\/api\/dms\/([a-z0-9_-]+)$/i);
      if (dmSendMatch && method === 'POST') {
        const { user: me } = await requireAuth(req);
        const peerId = dmSendMatch[1];
        if (peerId === me.id) return json(res, 400, { error: 'Cannot message yourself' });
        const peer = await getUser(db, peerId);
        if (!peer) return json(res, 404, { error: 'User not found' });

        const isBlockedEither = await db.one(
          `SELECT 1 FROM public.blocked_users
           WHERE (user_id = $1 AND blocked_id = $2) OR (user_id = $2 AND blocked_id = $1)`,
          [me.id, peerId]
        );
        if (isBlockedEither) return json(res, 403, { error: 'Cannot message this user' });

        const connected = await db.one(
          `SELECT 1 FROM public.friendships WHERE (user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1)
           UNION
           SELECT 1 FROM public.memberships m1 JOIN public.memberships m2 ON m1.group_id = m2.group_id WHERE m1.user_id = $1 AND m2.user_id = $2
           LIMIT 1`,
          [me.id, peerId]
        );
        if (!connected) return json(res, 403, { error: 'Add as a familiar face or share a group to message' });

        const body = await readBody(req);
        const text = String(body.text || '').trim().slice(0, 500);
        if (!text) return json(res, 400, { error: 'Message text is required' });

        await db.query(
          'INSERT INTO public.direct_messages (sender_id, recipient_id, text, created_at) VALUES ($1, $2, $3, $4)',
          [me.id, peerId, text, nowTs]
        );
        broadcast({ type: 'state_changed', dmFrom: me.id, dmTo: peerId });
        return json(res, 201, attachMeta(await getFullState(db, me.id, nowTs)));
      }

      const planMatch = path.match(/^\/api\/groups\/([a-z0-9_-]+)\/plans\/(\d+)\/toggle$/i);
      if (planMatch && method === 'POST') {
        const { user } = await requireAuth(req);
        const currentUserId = user.id;
        const [, groupId, msgIdStr] = planMatch;
        const msgId = Number(msgIdStr);
        const msg = await db.one(
          'SELECT * FROM public.messages WHERE id = $1 AND group_id = $2 AND plan_what IS NOT NULL',
          [msgId, groupId]
        );
        if (!msg) return json(res, 404, { error: 'Plan not found' });

        const membership = await db.one(
          'SELECT 1 FROM public.memberships WHERE group_id = $1 AND user_id = $2',
          [groupId, currentUserId]
        );
        if (!membership) return json(res, 403, { error: 'Join the group first' });

        const existing = await db.one(
          'SELECT 1 FROM public.plan_participants WHERE message_id = $1 AND user_id = $2',
          [msgId, currentUserId]
        );
        if (existing) {
          await db.query('DELETE FROM public.plan_participants WHERE message_id = $1 AND user_id = $2', [msgId, currentUserId]);
        } else {
          await db.query('INSERT INTO public.plan_participants (message_id, user_id) VALUES ($1, $2)', [msgId, currentUserId]);
        }
        broadcast({ type: 'state_changed', groupId });
        return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
      }

      const friendMatch = path.match(/^\/api\/friends\/([a-z0-9_-]+)\/toggle$/i);
      if (friendMatch && method === 'POST') {
        const { user: me } = await requireAuth(req);
        const currentUserId = me.id;
        const targetId = friendMatch[1];
        if (targetId === currentUserId) return json(res, 400, { error: 'Cannot friend yourself' });
        const target = await getUser(db, targetId);
        if (!target) return json(res, 404, { error: 'User not found' });

        const existing = await db.one(
          'SELECT 1 FROM public.friendships WHERE user_id = $1 AND friend_id = $2',
          [currentUserId, targetId]
        );
        if (existing) {
          await db.query('DELETE FROM public.friendships WHERE user_id = $1 AND friend_id = $2', [currentUserId, targetId]);
        } else {
          await db.query(
            'INSERT INTO public.friendships (user_id, friend_id, created_at) VALUES ($1, $2, $3)',
            [currentUserId, targetId, nowTs]
          );
          await createNotification(db, {
            userId: targetId,
            type: 'friend_added',
            title: `${me?.name || 'Someone'} added you as a familiar face`,
            body: 'You can now join each other’s friends-only meetups.',
            link: '#profile'
          });
        }
        broadcast({ type: 'state_changed' });
        return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
      }

      const blockMatch = path.match(/^\/api\/blocks\/([a-z0-9_-]+)\/toggle$/i);
      if (blockMatch && method === 'POST') {
        const { user: me } = await requireAuth(req);
        const currentUserId = me.id;
        const targetId = blockMatch[1];
        if (targetId === currentUserId) return json(res, 400, { error: 'Cannot block yourself' });
        const target = await getUser(db, targetId);
        if (!target) return json(res, 404, { error: 'User not found' });

        const existing = await db.one(
          'SELECT 1 FROM public.blocked_users WHERE user_id = $1 AND blocked_id = $2',
          [currentUserId, targetId]
        );
        if (existing) {
          await db.query('DELETE FROM public.blocked_users WHERE user_id = $1 AND blocked_id = $2', [currentUserId, targetId]);
        } else {
          await db.query(
            'INSERT INTO public.blocked_users (user_id, blocked_id, created_at) VALUES ($1, $2, $3)',
            [currentUserId, targetId, nowTs]
          );
          await db.query(
            'DELETE FROM public.friendships WHERE (user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1)',
            [currentUserId, targetId]
          );
        }
        return json(res, 200, attachMeta(await getFullState(db, currentUserId, nowTs)));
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
          if (!(await getUser(db, targetId))) return json(res, 404, { error: 'User not found' });
        } else {
          const exists = await db.one('SELECT 1 FROM public.groups WHERE id = $1', [targetId]);
          if (!exists) return json(res, 404, { error: 'Group not found' });
        }

        const inserted = await db.one(
          `INSERT INTO public.reports (reporter_id, target_type, target_id, reason, details, created_at)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [me.id, targetType, targetId, reason, details, nowTs]
        );

        return json(res, 201, { ok: true, id: Number(inserted.id) });
      }

      if (path === '/api/reset' && method === 'POST') {
        if (!allowDemoReset) {
          return json(res, 403, { error: 'Demo reset is disabled' });
        }
        const { claims } = await requireAuth(req);
        await seedDatabase(db);
        const { user } = await provisionUserFromAuth0(db, claims);
        broadcast({ type: 'state_changed' });
        return json(res, 200, attachMeta(await getFullState(db, user.id, nowTs)));
      }

      // Shareable Open Graph group link (/g/:id)
      const shareMatch = path.match(/^\/g\/([a-z0-9_-]+)$/i);
      if (shareMatch && method === 'GET') {
        const groupId = shareMatch[1];
        const invite = String(url.searchParams.get('invite') || '').trim();
        const row = await db.one('SELECT * FROM public.groups WHERE id = $1', [groupId]);
        const validInvite = row && invite && invite === row.invite_token;
        const canPreview = row && (!row.friends_only || validInvite);
        const title = canPreview ? `${row.name} · Common` : 'Common · Weekly small-group meetups';
        const description = canPreview
          ? `${row.desc} — ${row.city || row.area}, ${row.country || 'Germany'} (${row.time})`
          : 'You have been invited to join a small weekly meetup on Common.';
        const hashTarget = row
          ? `/#group-${encodeURIComponent(row.id)}${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`
          : '/#discover';
        const redirectScript = `location.replace(${JSON.stringify(hashTarget)});`;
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
  <script>${redirectScript}</script>
</body>
</html>`;
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': `default-src 'none'; script-src ${sha256Source(redirectScript)}; base-uri 'none'; frame-ancestors 'none'`
        });
        return res.end(html);
      }

      // Static files
      if (method === 'GET' && !path.startsWith('/api/')) {
        const cleanPath = path === '/' ? '/index.html' : path;
        const fullPath = resolve(PUBLIC_DIR, '.' + cleanPath);
        if (fullPath !== PUBLIC_DIR && !fullPath.startsWith(PUBLIC_DIR + sep)) {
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
      if (res.headersSent) {
        if (!(err instanceof AuthError) && !(err instanceof HttpError)) {
          emitLog({
            level: 'error',
            id: reqId,
            method,
            path: redactPath(path),
            msg: err?.message || String(err),
            stack: err?.stack
          });
        }
        res.end();
        return;
      }
      if (err instanceof AuthError) {
        const hdrs = err.status === 401 ? { 'WWW-Authenticate': 'Bearer realm="common-app"' } : {};
        return json(res, err.status, { error: err.message, code: err.code }, hdrs);
      }
      if (err instanceof HttpError) {
        return json(res, err.status, { error: err.message });
      }
      // Never leak internal error details (SQL, stack traces) to clients
      if (logger) {
        emitLog({
          level: 'error',
          id: reqId,
          method,
          path: redactPath(path),
          msg: err?.message || String(err),
          stack: err?.stack
        });
      } else {
        console.error(err);
      }
      return json(res, 500, { error: 'Internal server error', requestId: reqId });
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
  const db = await createDb(process.env.DATABASE_URL);
  const host = process.env.BIND_HOST || '127.0.0.1';
  const logRequests = String(process.env.LOG_REQUESTS || 'true').toLowerCase() !== 'false';
  const app = createApp(db, {
    authConfig,
    logger: logRequests ? entry => console.log(JSON.stringify(entry)) : null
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

  server.listen(port, host, () => {
    console.log(`Common running at http://${host}:${port} (PostgreSQL)`);
    if (authConfig.configured) {
      console.log(`Auth0 configured for tenant ${authConfig.domain}`);
    } else {
      console.log('Auth0 not configured yet — set AUTH0_DOMAIN and AUTH0_CLIENT_ID in .env');
    }
  });
}
