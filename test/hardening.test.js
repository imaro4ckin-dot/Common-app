import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { classifyRequest, createRateLimiter } from '../src/ratelimit.js';
import {
  SECURITY_HEADERS,
  buildCsp,
  clientIp,
  hashInlineScripts,
  redactPath,
  sha256Source
} from '../src/security.js';
import { createAvatarStore } from '../src/storage.js';

test('rate limiter: fixed window, Retry-After, expiry and bounded key store', () => {
  let now = 1000;
  const limiter = createRateLimiter({ windowMs: 10_000, max: 2, maxKeys: 2, now: () => now });

  assert.equal(limiter.hit('a').allowed, true);
  assert.equal(limiter.hit('a').remaining, 0);
  const denied = limiter.hit('a');
  assert.equal(denied.allowed, false);
  assert.equal(denied.retryAfterSec, 10);

  // Other keys are independent
  assert.equal(limiter.hit('b').allowed, true);
  // Key store is bounded: a third key evicts the oldest entry instead of growing
  limiter.hit('c');
  assert.ok(limiter.size() <= 2);

  // Window expires and counters reset
  now += 11_000;
  assert.equal(limiter.hit('a').allowed, true);
  limiter.reset();
  assert.equal(limiter.size(), 0);

  // Expired entries are swept when the store is full
  const small = createRateLimiter({ windowMs: 1000, max: 5, maxKeys: 1, now: () => now });
  small.hit('x');
  now += 2000;
  small.hit('y');
  assert.equal(small.size(), 1);
});

test('rate limiter: request classification buckets', () => {
  assert.equal(classifyRequest('GET', '/'), null);
  assert.equal(classifyRequest('GET', '/app.js'), null);
  assert.equal(classifyRequest('GET', '/api/health'), null);
  assert.equal(classifyRequest('GET', '/api/state'), 'read');
  assert.equal(classifyRequest('HEAD', '/api/state'), 'read');
  assert.equal(classifyRequest('PATCH', '/api/me'), 'write');
  assert.equal(classifyRequest('POST', '/api/groups/run/messages'), 'write');
  assert.equal(classifyRequest('POST', '/api/groups'), 'heavy');
  assert.equal(classifyRequest('POST', '/api/reports'), 'heavy');
  assert.equal(classifyRequest('POST', '/api/ai/concierge'), 'heavy');
});

test('security helpers: CSP, inline script hashes, path redaction and client IP', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const hashes = hashInlineScripts(html);
  assert.equal(hashes.length, 1, 'index.html has exactly one inline script (theme bootstrap)');
  assert.match(hashes[0], /^'sha256-[A-Za-z0-9+/]+=*'$/);
  assert.equal(hashInlineScripts('<script src="/x.js"></script><script>  </script>').length, 0);
  assert.equal(sha256Source('abc'), "'sha256-ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0='");

  const csp = buildCsp({ authDomain: 'tenant.us.auth0.com', scriptHashes: hashes });
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /connect-src [^;]*https:\/\/tenant\.us\.auth0\.com/);
  assert.match(csp, /frame-src https:\/\/tenant\.us\.auth0\.com/);
  assert.ok(csp.includes(hashes[0]));
  assert.equal(csp.includes("script-src 'self' 'unsafe-inline'"), false);
  assert.match(buildCsp(), /frame-src 'none'/);

  assert.equal(SECURITY_HEADERS['X-Content-Type-Options'], 'nosniff');
  assert.equal(SECURITY_HEADERS['X-Frame-Options'], 'DENY');

  assert.equal(redactPath('/api/calendar/SECRETTOKEN1234567890.ics'), '/api/calendar/:token.ics');
  assert.equal(redactPath('/api/state'), '/api/state');

  assert.equal(clientIp({ headers: {}, socket: { remoteAddress: '10.0.0.5' } }), '10.0.0.5');
  assert.equal(clientIp({ headers: {} }), 'unknown');
  assert.equal(clientIp({ headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' }, socket: { remoteAddress: '10.0.0.1' } }, true), '203.0.113.9');
  assert.equal(clientIp({ headers: { 'x-forwarded-for': '203.0.113.9' }, socket: { remoteAddress: '10.0.0.1' } }, false), '10.0.0.1');
});

test('avatar store: disabled without config, uploads to Supabase Storage, rejects bad input, removes owned objects', async () => {
  assert.equal(createAvatarStore({ env: {} }).enabled, false);
  assert.equal(createAvatarStore({ env: { SUPABASE_URL: 'http://insecure.example.com', SUPABASE_SERVICE_ROLE_KEY: 'k' } }).enabled, false);
  await assert.rejects(() => createAvatarStore({ env: {} }).uploadDataUrl('me', 'data:image/png;base64,AAAA'), /not configured/);
  assert.equal(await createAvatarStore({ env: {} }).remove('https://x.supabase.co/a.png'), false);

  const calls = [];
  let nextOk = true;
  const store = createAvatarStore({
    env: { SUPABASE_URL: 'https://proj.supabase.co/', SUPABASE_SERVICE_ROLE_KEY: 'service-key' },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: nextOk, status: nextOk ? 200 : 500 };
    }
  });
  assert.equal(store.enabled, true);

  const dataUrl = `data:image/webp;base64,${'A'.repeat(32)}`;
  const publicUrl = await store.uploadDataUrl('user/../1', dataUrl);
  assert.match(publicUrl, /^https:\/\/proj\.supabase\.co\/storage\/v1\/object\/public\/avatars\/user_{4}1\/[0-9a-f]{16}\.webp$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer service-key');
  assert.equal(calls[0].init.headers['Content-Type'], 'image/webp');
  assert.ok(Buffer.isBuffer(calls[0].init.body));

  await assert.rejects(() => store.uploadDataUrl('me', 'data:image/svg+xml;base64,PHN2Zz4='), /Unsupported/);
  nextOk = false;
  await assert.rejects(() => store.uploadDataUrl('me', dataUrl), /upload failed \(500\)/);
  nextOk = true;

  // Only objects inside our own public bucket prefix are ever deleted
  assert.equal(await store.remove('https://evil.example.com/a.png'), false);
  assert.equal(await store.remove(`${store.publicPrefix}../secret`), false);
  assert.equal(await store.remove(store.publicPrefix), false);
  const before = calls.length;
  assert.equal(await store.remove(publicUrl), true);
  assert.equal(calls.length, before + 1);
  assert.equal(calls.at(-1).init.method, 'DELETE');
});
