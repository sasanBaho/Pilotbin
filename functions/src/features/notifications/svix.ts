import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Resend signs its webhooks the Svix way (D-180 §10): HMAC-SHA256 over `id.timestamp.body` with
 * the base64 key after `whsec_`, sent as `v1,<base64>` (several may be listed, space-separated).
 * Our own few lines instead of a dependency; timestamps older or newer than 5 minutes are refused.
 */
export const SVIX_TOLERANCE_SECONDS = 5 * 60;

export interface SvixHeaders {
  id: string | null;
  timestamp: string | null;
  signature: string | null;
}

export function verifySvix(
  secret: string,
  headers: SvixHeaders,
  rawBody: Buffer,
  nowMs: number,
): boolean {
  const { id, timestamp, signature } = headers;
  if (id === null || timestamp === null || signature === null) return false;
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id) || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > SVIX_TOLERANCE_SECONDS) return false;
  if (!secret.startsWith('whsec_')) return false;
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  if (key.length === 0) return false;
  const expected = Buffer.from(
    createHmac('sha256', key).update(`${id}.${timestamp}.`).update(rawBody).digest('base64'),
  );
  return signature.split(' ').some((part) => {
    const [version, value] = part.split(',');
    if (version !== 'v1' || value === undefined) return false;
    const given = Buffer.from(value);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** For tests: the header Resend would send for this body. */
export function signSvix(secret: string, id: string, timestamp: number, rawBody: string): string {
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  const mac = createHmac('sha256', key)
    .update(`${id}.${String(timestamp)}.${rawBody}`)
    .digest('base64');
  return `v1,${mac}`;
}
