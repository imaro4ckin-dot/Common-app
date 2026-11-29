import { createHash } from 'node:crypto';

export const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), payment=(), geolocation=(self)',
  'Cross-Origin-Resource-Policy': 'same-origin'
});

export function sha256Source(text) {
  return `'sha256-${createHash('sha256').update(String(text), 'utf8').digest('base64')}'`;
}

/** CSP source hashes for every inline <script> (without src) found in an HTML document. */
export function hashInlineScripts(html) {
  const hashes = [];
  for (const m of String(html).matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    if (m[1].trim()) hashes.push(sha256Source(m[1]));
  }
  return hashes;
}

/** Content-Security-Policy for the SPA shell (Auth0 SPA JS, Leaflet via esm.sh, OSM tiles, Nominatim). */
export function buildCsp({ authDomain = '', scriptHashes = [] } = {}) {
  const auth = authDomain ? `https://${authDomain}` : '';
  const directives = {
    'default-src': ["'self'"],
    'script-src': ["'self'", ...scriptHashes, 'https://cdn.auth0.com', 'https://esm.sh'],
    'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://unpkg.com'],
    'font-src': ["'self'", 'https://fonts.gstatic.com', 'data:'],
    'img-src': ["'self'", 'data:', 'blob:', 'https:'],
    'connect-src': ["'self'", 'https://nominatim.openstreetmap.org', 'https://esm.sh', auth].filter(Boolean),
    'frame-src': auth ? [auth] : ["'none'"],
    'worker-src': ["'self'", 'blob:'],
    'manifest-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"]
  };
  return Object.entries(directives).map(([name, values]) => `${name} ${values.join(' ')}`).join('; ');
}

/** Never log personal calendar feed tokens. */
export function redactPath(pathname) {
  return String(pathname).replace(/^(\/api\/calendar\/)[^/]+(\.ics)$/i, '$1:token$2');
}

export function clientIp(req, trustProxy = false) {
  if (trustProxy) {
    const forwarded = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return req.socket?.remoteAddress || 'unknown';
}
