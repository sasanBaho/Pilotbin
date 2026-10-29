import type { CompanyId } from '@pilotbin/shared';

/**
 * When this manager last looked at Activity → Requests, on this device, for this company
 * (D-121): the bell counts the requests updated since (a new answer updates its request). Kept in
 * localStorage until Phase 9 brings notifications with read state. Blocked storage: nothing is
 * remembered, so the bell never shows this kind.
 */
export const requestsSeenKey = (uid: string, companyId: CompanyId) =>
  `pilotbin.requestsSeen.${uid}.${companyId}`;

export function readRequestsSeen(uid: string, companyId: CompanyId): number | null {
  try {
    const raw = localStorage.getItem(requestsSeenKey(uid, companyId));
    const ms = raw === null ? NaN : Number(raw);
    return Number.isSafeInteger(ms) && ms > 0 ? ms : null;
  } catch {
    return null;
  }
}

/** Records "seen now"; false when storage is blocked. */
export function writeRequestsSeen(uid: string, companyId: CompanyId, atMs: number): boolean {
  try {
    localStorage.setItem(requestsSeenKey(uid, companyId), String(atMs));
    return true;
  } catch {
    return false;
  }
}
