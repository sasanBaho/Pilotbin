import { companyIdSchema, inviteIdSchema, inviteTokenSchema } from '@pilotbin/shared';

/**
 * The invite a signed-out person opened, kept while they sign in or sign up (D-068 decision 1).
 *
 * - Only in this tab's sessionStorage (in memory if storage is blocked): never localStorage,
 *   cookies, the URL or any log.
 * - Read back only through readPendingInvite(), which re-validates it and clears anything
 *   malformed or older than a day, so a stale or tampered entry can never steer a redirect.
 * - Cleared on accept, on INVITE_INVALID, on "Not now", and on sign-out (except the two
 *   sign-outs the invite page itself starts to switch account).
 */
export interface InviteRef {
  companyId: string;
  inviteId: string;
  token: string;
}

export const PENDING_INVITE_KEY = 'pilotbin.pendingInvite';
/** Older entries are dropped: the person can open the link again. */
export const PENDING_INVITE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 60_000;

let memory: string | null = null;

function storage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function validInvite(value: { companyId?: unknown; inviteId?: unknown; token?: unknown }) {
  const companyId = companyIdSchema.safeParse(value.companyId);
  const inviteId = inviteIdSchema.safeParse(value.inviteId);
  const token = inviteTokenSchema.safeParse(value.token);
  return companyId.success && inviteId.success && token.success
    ? { companyId: companyId.data, inviteId: inviteId.data, token: token.data }
    : null;
}

/**
 * The invite in a link's fragment: exactly `c`, `i` and `t`, once each, all well-formed.
 * Anything else (missing, repeated, extra keys, a truncated token) is null.
 */
export function parseInviteFragment(hash: string): InviteRef | null {
  if (!hash.startsWith('#') || hash.length > 512) return null;
  const params = new URLSearchParams(hash.slice(1));
  const keys = [...params.keys()];
  if (keys.length !== 3 || [...new Set(keys)].sort().join() !== 'c,i,t') return null;
  return validInvite({
    companyId: params.get('c'),
    inviteId: params.get('i'),
    token: params.get('t'),
  });
}

export function savePendingInvite(invite: InviteRef, nowMs: number = Date.now()): void {
  const valid = validInvite(invite);
  if (valid === null) return;
  const raw = JSON.stringify({ ...valid, savedAt: nowMs });
  memory = raw;
  try {
    storage()?.setItem(PENDING_INVITE_KEY, raw);
  } catch {
    // Blocked or full: the in-memory copy covers this page load.
  }
}

export function clearPendingInvite(): void {
  memory = null;
  try {
    storage()?.removeItem(PENDING_INVITE_KEY);
  } catch {
    // Nothing to clear.
  }
}

/**
 * The pending invite, or null. A malformed, future-dated or day-old entry is cleared here, so
 * every redirect point that asks (sign-in, check-email, onboarding) drops it.
 */
export function readPendingInvite(nowMs: number = Date.now()): InviteRef | null {
  // The in-memory copy stands in only when storage itself is unavailable; otherwise storage is
  // the truth, so an entry removed there is gone even if this page load still remembers it.
  let raw: string | null;
  try {
    const store = storage();
    raw = store === null ? memory : store.getItem(PENDING_INVITE_KEY);
  } catch {
    raw = memory;
  }
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    const savedAt = value?.['savedAt'];
    const invite = value === null ? null : validInvite(value);
    const fresh =
      typeof savedAt === 'number' &&
      savedAt <= nowMs + CLOCK_SKEW_MS &&
      nowMs - savedAt <= PENDING_INVITE_MAX_AGE_MS;
    if (invite !== null && fresh) return invite;
  } catch {
    // Not JSON: cleared below.
  }
  clearPendingInvite();
  return null;
}

/** The link a manager copies (D-068 decision 6): the configured app URL, else this origin. */
export function buildInviteLink(origin: string, invite: InviteRef): string {
  const fragment = new URLSearchParams({
    c: invite.companyId,
    i: invite.inviteId,
    t: invite.token,
  });
  return `${origin}/invite/#${fragment.toString()}`;
}
