import type { CompanyId } from '@pilotbin/shared';
import { z } from 'zod';

/**
 * The audience a manager last sent to (D-111), on this device only: per company and per
 * manager, in localStorage. A convenience, never authoritative: the sheet opens on the mode used
 * last and offers "Same people as last time", but ticks nobody by itself. Storage that is
 * blocked, full or holds something else reads as nothing (the sheet opens on Everyone).
 */
export interface RememberedAudience {
  mode: 'everyone' | 'people';
  uids: string[];
}

const KEY_PREFIX = 'pilotbin.confirmAudience';
const storedSchema = z.strictObject({
  mode: z.enum(['everyone', 'people']),
  uids: z.array(z.string().min(1).max(128)).max(20),
});

export function rememberedAudienceKey(companyId: CompanyId, uid: string): string {
  return `${KEY_PREFIX}.${companyId}.${uid}`;
}

export function readRememberedAudience(
  companyId: CompanyId,
  uid: string | null,
): RememberedAudience | null {
  if (uid === null) return null;
  try {
    const raw = localStorage.getItem(rememberedAudienceKey(companyId, uid));
    if (raw === null) return null;
    const parsed = storedSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeRememberedAudience(
  companyId: CompanyId,
  uid: string | null,
  audience: RememberedAudience,
): void {
  if (uid === null) return;
  try {
    localStorage.setItem(rememberedAudienceKey(companyId, uid), JSON.stringify(audience));
  } catch {
    // Blocked or full: next time the sheet opens on Everyone.
  }
}
