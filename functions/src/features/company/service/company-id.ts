import { createHash } from 'node:crypto';

import type { CompanyId } from '@pilotbin/shared';

/**
 * Company ID = first 128 bits of SHA-256(`uid|requestId`) as lowercase hex (D-034). The same
 * caller retrying with the same requestId gets the same ID; another user's requestId cannot
 * collide with it. The raw requestId is never used as the ID. uids cannot contain `|`
 * (uidSchema), so the separator is unambiguous.
 */
export function deriveCompanyId(uid: string, requestId: string): CompanyId {
  return createHash('sha256').update(`${uid}|${requestId}`).digest('hex').slice(0, 32);
}
