import { AppError } from './errors';

/** Tolerated clock difference for an auth_time slightly in the future. */
const CLOCK_SKEW_MS = 60_000;

/**
 * D-064: sensitive member actions (role changes, removal, inviting a manager) need a sign-in
 * within `minutes`. `authTime` is the token's `auth_time` in seconds; a missing, non-numeric or
 * far-future value is treated as stale (fail closed). The UI answers RECENT_SIGN_IN_REQUIRED by
 * asking the user to sign in again and force-refreshing the ID token (D-067).
 *
 * Call it after the membership and capability checks, so a non-member never learns about it.
 */
export function assertRecentSignIn(authTime: number | null, nowMs: number, minutes: number): void {
  if (authTime === null || !Number.isFinite(authTime)) {
    throw new AppError('RECENT_SIGN_IN_REQUIRED', 'auth_time_missing');
  }
  const signedInMs = authTime * 1000;
  if (signedInMs > nowMs + CLOCK_SKEW_MS) {
    throw new AppError('RECENT_SIGN_IN_REQUIRED', 'auth_time_future');
  }
  if (nowMs - signedInMs > minutes * 60_000) {
    throw new AppError('RECENT_SIGN_IN_REQUIRED', 'auth_time_stale');
  }
}
