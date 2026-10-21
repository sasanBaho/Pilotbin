import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { INVITE_TOKEN_BYTES } from '@pilotbin/shared';

/**
 * Invite tokens (D-063, D-067): 256 random bits, base64url (43 characters). The token appears
 * only in the invite link (in its fragment) and in the inviteMember response; Firestore stores
 * only its SHA-256, and nothing ever logs it.
 */
export function generateInviteToken(): string {
  return randomBytes(INVITE_TOKEN_BYTES).toString('base64url');
}

/** SHA-256 of the token's UTF-8 bytes, lowercase hex (64 characters). */
export function hashInviteToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

const ZERO_HASH = '0'.repeat(64);

/**
 * Constant-time comparison of the presented token's hash with the stored one. `storedHash` is
 * undefined when there is no invite to compare with: the hash is still computed and compared,
 * against a value no token can produce, so "no such invite" takes the same work as "wrong token".
 */
export function inviteTokenMatches(token: string, storedHash: string | undefined): boolean {
  const presented = Buffer.from(hashInviteToken(token), 'hex');
  const stored = Buffer.from(
    storedHash !== undefined && /^[0-9a-f]{64}$/.test(storedHash) ? storedHash : ZERO_HASH,
    'hex',
  );
  return timingSafeEqual(presented, stored) && storedHash !== undefined;
}
