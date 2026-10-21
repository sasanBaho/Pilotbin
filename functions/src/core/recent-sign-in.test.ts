import { describe, expect, it } from 'vitest';

import { AppError } from './errors';
import { assertRecentSignIn } from './recent-sign-in';

const NOW = Date.UTC(2026, 9, 20, 12);
const seconds = (minutesAgo: number) => Math.floor(NOW / 1000) - minutesAgo * 60;

function outcome(authTime: number | null, minutes = 5): string {
  try {
    assertRecentSignIn(authTime, NOW, minutes);
    return 'ok';
  } catch (error) {
    if (error instanceof AppError) return `${error.code}:${error.reason ?? ''}`;
    throw error;
  }
}

describe('assertRecentSignIn (D-064)', () => {
  it.each([
    [0, 'ok'],
    [4, 'ok'],
    [5, 'ok'],
    [5.02, 'RECENT_SIGN_IN_REQUIRED:auth_time_stale'],
    [6, 'RECENT_SIGN_IN_REQUIRED:auth_time_stale'],
    [24 * 60, 'RECENT_SIGN_IN_REQUIRED:auth_time_stale'],
  ])('signed in %s minutes ago → %s', (minutesAgo, expected) => {
    expect(outcome(seconds(minutesAgo))).toBe(expected);
  });

  it('honours the configured window', () => {
    expect(outcome(seconds(9), 10)).toBe('ok');
    expect(outcome(seconds(11), 10)).toBe('RECENT_SIGN_IN_REQUIRED:auth_time_stale');
  });

  it('treats a missing, non-finite or far-future auth_time as stale', () => {
    expect(outcome(null)).toBe('RECENT_SIGN_IN_REQUIRED:auth_time_missing');
    expect(outcome(Number.NaN)).toBe('RECENT_SIGN_IN_REQUIRED:auth_time_missing');
    expect(outcome(seconds(-30))).toBe('RECENT_SIGN_IN_REQUIRED:auth_time_future');
    // A few seconds of clock skew is tolerated.
    expect(outcome(seconds(-0.5))).toBe('ok');
  });
});
