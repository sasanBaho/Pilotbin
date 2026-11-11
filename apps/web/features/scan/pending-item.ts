import { isItemId } from './item-link';

/**
 * The scanned item a signed-out person opened, kept while they sign in (D-179), the same way as
 * the pending invite (D-068):
 *
 * - only in this tab's sessionStorage (in memory if storage is blocked);
 * - read back only through readPendingItem(), which re-validates it and clears anything
 *   malformed, future-dated or older than an hour, so a stale or tampered entry can't steer a
 *   redirect;
 * - cleared when the landing page has answered (found or not), and on sign-out (except the
 *   not-found screen's "Switch account", which keeps it).
 */
export const PENDING_ITEM_KEY = 'pilotbin.pendingItem';
export const PENDING_ITEM_MAX_AGE_MS = 60 * 60 * 1000;
const CLOCK_SKEW_MS = 60_000;

let memory: string | null = null;

function storage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function savePendingItem(itemId: string, nowMs: number = Date.now()): void {
  if (!isItemId(itemId)) return;
  const raw = JSON.stringify({ itemId, savedAt: nowMs });
  memory = raw;
  try {
    storage()?.setItem(PENDING_ITEM_KEY, raw);
  } catch {
    // Blocked or full: the in-memory copy covers this page load.
  }
}

export function clearPendingItem(): void {
  memory = null;
  try {
    storage()?.removeItem(PENDING_ITEM_KEY);
  } catch {
    // Nothing to clear.
  }
}

/** The pending item's ID, or null; a malformed, future-dated or hour-old entry is cleared. */
export function readPendingItem(nowMs: number = Date.now()): string | null {
  let raw: string | null;
  try {
    const store = storage();
    raw = store === null ? memory : store.getItem(PENDING_ITEM_KEY);
  } catch {
    raw = memory;
  }
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    const itemId = value?.['itemId'];
    const savedAt = value?.['savedAt'];
    const fresh =
      typeof savedAt === 'number' &&
      savedAt <= nowMs + CLOCK_SKEW_MS &&
      nowMs - savedAt <= PENDING_ITEM_MAX_AGE_MS;
    if (isItemId(itemId) && fresh) return itemId;
  } catch {
    // Not JSON: cleared below.
  }
  clearPendingItem();
  return null;
}
