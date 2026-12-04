import { randomBytes } from 'node:crypto';

const DATA_URL_RE = /^data:(image\/(?:jpeg|png|webp));base64,([a-z0-9+/=]+)$/i;
const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/**
 * Supabase Storage avatar store (public `avatars` bucket, server-side uploads with the
 * service-role key so no client-side storage policies are needed).
 * Disabled (`enabled === false`) unless SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set.
 */
export function createAvatarStore({ env = process.env, fetchImpl = globalThis.fetch, bucket = 'avatars' } = {}) {
  const baseUrl = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const enabled = /^https:\/\/[a-z0-9.-]+$/i.test(baseUrl) && Boolean(serviceKey) && typeof fetchImpl === 'function';
  const publicPrefix = `${baseUrl}/storage/v1/object/public/${bucket}/`;

  function authHeaders(extra = {}) {
    return { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey, ...extra };
  }

  async function uploadDataUrl(userId, dataUrl) {
    if (!enabled) throw new Error('Avatar storage is not configured');
    const match = DATA_URL_RE.exec(String(dataUrl));
    if (!match) throw new Error('Unsupported avatar data URL');
    const mime = match[1].toLowerCase();
    const owner = String(userId).replace(/[^a-z0-9_-]/gi, '_').slice(0, 64) || 'user';
    const objectPath = `${owner}/${randomBytes(8).toString('hex')}.${EXTENSIONS[mime]}`;
    const res = await fetchImpl(`${baseUrl}/storage/v1/object/${bucket}/${objectPath}`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': mime, 'Cache-Control': 'max-age=31536000', 'x-upsert': 'false' }),
      body: Buffer.from(match[2], 'base64'),
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(8000) : undefined
    });
    if (!res.ok) throw new Error(`Avatar upload failed (${res.status})`);
    return `${publicPrefix}${objectPath}`;
  }

  /** Best-effort delete of a previously uploaded avatar; ignores URLs not owned by this bucket. */
  async function remove(url) {
    if (!enabled || typeof url !== 'string' || !url.startsWith(publicPrefix)) return false;
    const objectPath = url.slice(publicPrefix.length);
    if (!objectPath || objectPath.includes('..')) return false;
    const res = await fetchImpl(`${baseUrl}/storage/v1/object/${bucket}/${objectPath}`, {
      method: 'DELETE',
      headers: authHeaders(),
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(8000) : undefined
    });
    return Boolean(res.ok);
  }

  return { enabled, bucket, publicPrefix, uploadDataUrl, remove };
}
