import { createHash, randomBytes } from 'node:crypto';

const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
const PLACEHOLDER_DOMAINS = new Set([
  'your-tenant.auth0.com',
  'your-tenant.us.auth0.com',
  'your-domain.auth0.com',
  'example.auth0.com'
]);
const PLACEHOLDER_CLIENT_IDS = new Set([
  'your-spa-client-id',
  'your-client-id',
  'YOUR_CLIENT_ID'
]);

export class AuthError extends Error {
  constructor(message, status = 401, code = 'unauthorized') {
    super(message);
    this.name = 'AuthError';
    this.status = status;
    this.code = code;
  }
}

export function normalizeDomain(raw) {
  if (typeof raw !== 'string') return '';
  let value = raw.trim();
  if (!value) return '';
  value = value.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (!HOSTNAME_RE.test(value)) return '';
  if (PLACEHOLDER_DOMAINS.has(value.toLowerCase())) return '';
  return value;
}

export function getAuthConfig(env = process.env) {
  const domain = normalizeDomain(env.AUTH0_DOMAIN || '');
  const rawClientId = String(env.AUTH0_CLIENT_ID || '').trim();
  const clientId = rawClientId && !PLACEHOLDER_CLIENT_IDS.has(rawClientId) ? rawClientId : '';
  const audience = String(env.AUTH0_AUDIENCE || '').trim();
  const configured = Boolean(domain && clientId);
  return {
    configured,
    domain,
    clientId,
    audience
  };
}

export function extractBearerToken(req) {
  const header = req?.headers?.authorization;
  if (typeof header !== 'string') return null;
  const match = header.trim().match(/^Bearer\s+([^\s]+)$/i);
  return match ? match[1] : null;
}

export function createAuthVerifier(opts = {}) {
  const config = opts.config || getAuthConfig(opts.env);
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const getNow = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const cacheTtlMs = Number.isFinite(opts.cacheTtlMs) ? opts.cacheTtlMs : 5 * 60 * 1000;
  const maxCacheSize = Number.isFinite(opts.maxCacheSize) ? opts.maxCacheSize : 1000;
  const cache = new Map();

  function hashToken(token) {
    return createHash('sha256').update(token).digest('hex');
  }

  async function verifyAccessToken(accessToken) {
    if (!accessToken || typeof accessToken !== 'string') {
      throw new AuthError('Authentication required', 401, 'missing_token');
    }
    if (!config.configured || !config.domain) {
      throw new AuthError('Auth0 is not configured on the server', 503, 'auth_not_configured');
    }

    const now = getNow();
    const key = hashToken(accessToken);
    const cached = cache.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.claims;
    }
    if (cached) cache.delete(key);

    let res;
    try {
      res = await fetchImpl(`https://${config.domain}/userinfo`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json'
        },
        signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(8000) : undefined
      });
    } catch {
      throw new AuthError('Could not verify session with Auth0', 503, 'auth_unavailable');
    }

    if (res.status === 401 || res.status === 403) {
      throw new AuthError('Invalid or expired access token', 401, 'invalid_token');
    }
    if (!res.ok) {
      throw new AuthError('Auth0 verification failed', 503, 'auth_upstream_error');
    }

    let profile;
    try {
      profile = await res.json();
    } catch {
      throw new AuthError('Invalid response from Auth0', 503, 'auth_invalid_response');
    }

    if (!profile || typeof profile.sub !== 'string' || !profile.sub.trim()) {
      throw new AuthError('Invalid user claims from Auth0', 401, 'invalid_claims');
    }

    const claims = {
      sub: profile.sub.trim(),
      name: typeof profile.name === 'string' ? profile.name.trim() : '',
      nickname: typeof profile.nickname === 'string' ? profile.nickname.trim() : '',
      email: typeof profile.email === 'string' ? profile.email.trim() : '',
      emailVerified: Boolean(profile.email_verified),
      picture: typeof profile.picture === 'string' ? profile.picture.trim() : ''
    };

    if (cache.size >= maxCacheSize) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey) cache.delete(oldestKey);
    }
    cache.set(key, { claims, expiresAt: now + cacheTtlMs });

    return claims;
  }

  return {
    config,
    verifyAccessToken,
    clearCache() {
      cache.clear();
    }
  };
}

export function createSseTicketStore(opts = {}) {
  const ttlMs = Number.isFinite(opts.ttlMs) ? opts.ttlMs : 60 * 1000;
  const maxTickets = Number.isFinite(opts.maxTickets) ? opts.maxTickets : 500;
  const getNow = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const tickets = new Map();

  function prune(now) {
    for (const [k, v] of tickets) {
      if (v.expiresAt <= now) tickets.delete(k);
    }
  }

  function issue(userId) {
    const now = getNow();
    prune(now);
    if (tickets.size >= maxTickets) {
      const oldestKey = tickets.keys().next().value;
      if (oldestKey) tickets.delete(oldestKey);
    }
    const ticket = randomBytes(24).toString('base64url');
    tickets.set(ticket, { userId, expiresAt: now + ttlMs });
    return ticket;
  }

  function consume(ticket) {
    if (typeof ticket !== 'string' || !ticket) return null;
    const entry = tickets.get(ticket);
    if (!entry) return null;
    tickets.delete(ticket);
    if (entry.expiresAt <= getNow()) return null;
    return entry.userId;
  }

  return { issue, consume };
}
