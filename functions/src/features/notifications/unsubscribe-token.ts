import { createHmac, timingSafeEqual } from 'node:crypto';

import { isCompanyId, type CompanyId } from '@pilotbin/shared';

/**
 * The unsubscribe link's token (D-180 §8): `base64url(v1|uid|companyId|stock) . base64url(HMAC)`
 * under NOTIFY_LINK_KEY. Stateless and unguessable; it names the uid (opaque), never an address,
 * and never expires (CASL: the link must keep working for at least 60 days).
 */
const VERSION = 'v1';
const KIND = 'stock';
const UID = /^[A-Za-z0-9_-]{1,128}$/;

const mac = (key: string, payload: string) =>
  createHmac('sha256', key).update(payload).digest('base64url');

export function makeUnsubscribeToken(key: string, uid: string, companyId: CompanyId): string {
  const payload = [VERSION, uid, companyId, KIND].join('|');
  return `${Buffer.from(payload).toString('base64url')}.${mac(key, payload)}`;
}

/** The person and company a token names, or null for anything forged, altered or malformed. */
export function readUnsubscribeToken(
  key: string,
  token: string,
): { uid: string; companyId: CompanyId } | null {
  const [encoded, signature, ...rest] = token.split('.');
  if (encoded === undefined || signature === undefined || rest.length > 0) return null;
  const payload = Buffer.from(encoded, 'base64url').toString('utf8');
  const expected = Buffer.from(mac(key, payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const [version, uid, companyId, kind, ...extra] = payload.split('|');
  if (version !== VERSION || kind !== KIND || extra.length > 0) return null;
  if (uid === undefined || !UID.test(uid) || !isCompanyId(companyId)) return null;
  return { uid, companyId };
}
