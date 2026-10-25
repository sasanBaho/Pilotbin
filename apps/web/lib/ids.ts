/**
 * A new request ID: a random version-4 UUID, the format the server's requestIdSchema accepts.
 *
 * `crypto.randomUUID()` exists only in secure contexts (HTTPS or localhost). The dev server
 * reached from a phone over the LAN (`http://192.168.x.x:3000`) is not one, and every save there
 * failed with "crypto.randomUUID is not a function". `crypto.getRandomValues()` works in any
 * context, so without randomUUID the same kind of ID is built from 16 random bytes (RFC 9562
 * §5.4: version 4 in byte 6, variant 10 in byte 8). Call this, never randomUUID (lint rule).
 */
export function newRequestId(source: Crypto = crypto): string {
  if (typeof source.randomUUID === 'function') return source.randomUUID();
  const bytes = source.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
