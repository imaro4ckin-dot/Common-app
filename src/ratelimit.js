/**
 * Minimal in-memory fixed-window rate limiter (single-instance).
 * For multi-instance deployments swap the Map for a shared store such as Redis.
 */
export function createRateLimiter({ windowMs = 60_000, max = 100, now = () => Date.now(), maxKeys = 10_000 } = {}) {
  const hits = new Map();

  function sweep(ts) {
    for (const [key, entry] of hits) {
      if (entry.resetAt <= ts) hits.delete(key);
    }
  }

  return {
    hit(key) {
      const ts = now();
      let entry = hits.get(key);
      if (!entry || entry.resetAt <= ts) {
        if (!entry && hits.size >= maxKeys) {
          sweep(ts);
          if (hits.size >= maxKeys) hits.delete(hits.keys().next().value);
        }
        entry = { count: 0, resetAt: ts + windowMs };
        hits.set(key, entry);
      }
      entry.count += 1;
      return {
        allowed: entry.count <= max,
        limit: max,
        remaining: Math.max(0, max - entry.count),
        retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - ts) / 1000))
      };
    },
    reset() {
      hits.clear();
    },
    size() {
      return hits.size;
    }
  };
}

/**
 * Classify a request into a rate-limit bucket.
 * - `null`: not limited (static files, health checks)
 * - `read`: GET/HEAD API calls
 * - `write`: mutating API calls
 * - `heavy`: abuse-prone creation endpoints (new groups, safety reports)
 */
export function classifyRequest(method, path) {
  if (!path.startsWith('/api/')) return null;
  if (path === '/api/health') return null;
  if (method === 'GET' || method === 'HEAD') return 'read';
  if (method === 'POST' && (path === '/api/groups' || path === '/api/reports' || path === '/api/ai/concierge')) return 'heavy';
  return 'write';
}
