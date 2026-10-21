import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildInviteLink,
  clearPendingInvite,
  parseInviteFragment,
  PENDING_INVITE_KEY,
  PENDING_INVITE_MAX_AGE_MS,
  readPendingInvite,
  savePendingInvite,
} from './pending-invite';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const I = 'abcdefghij0123456789';
const T = 'T'.repeat(42) + 'z';
const INVITE = { companyId: C, inviteId: I, token: T };
const NOW = Date.UTC(2026, 9, 21, 12);

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  clearPendingInvite();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('parseInviteFragment (D-068)', () => {
  it('accepts exactly c, i and t, in any order', () => {
    expect(parseInviteFragment(`#c=${C}&i=${I}&t=${T}`)).toEqual(INVITE);
    expect(parseInviteFragment(`#t=${T}&c=${C}&i=${I}`)).toEqual(INVITE);
  });

  it.each([
    ['empty', ''],
    ['no hash sign', `c=${C}&i=${I}&t=${T}`],
    ['missing the token', `#c=${C}&i=${I}`],
    ['a truncated token', `#c=${C}&i=${I}&t=${T.slice(0, 40)}`],
    ['a repeated key', `#c=${C}&i=${I}&t=${T}&t=${T}`],
    ['an extra key', `#c=${C}&i=${I}&t=${T}&next=/evil`],
    ['an uppercase company', `#c=${C.toUpperCase()}&i=${I}&t=${T}`],
    ['a path in the invite ID', `#c=${C}&i=../../x&t=${T}`],
    ['a huge fragment', `#c=${C}&i=${I}&t=${T}&x=${'y'.repeat(600)}`],
  ])('rejects %s', (_l, hash) => {
    expect(parseInviteFragment(hash)).toBeNull();
  });
});

describe('the pending invite store (D-068 decision 1)', () => {
  it('lives only in sessionStorage, never localStorage or cookies', () => {
    const local = vi.spyOn(Storage.prototype, 'setItem');
    savePendingInvite(INVITE, NOW);
    expect(local.mock.instances).toEqual([sessionStorage]);
    expect(localStorage.length).toBe(0);
    expect(document.cookie).toBe('');
    expect(readPendingInvite(NOW)).toEqual(INVITE);
  });

  it('clearing removes it everywhere', () => {
    savePendingInvite(INVITE, NOW);
    clearPendingInvite();
    expect(sessionStorage.getItem(PENDING_INVITE_KEY)).toBeNull();
    expect(readPendingInvite(NOW)).toBeNull();
  });

  it.each([
    ['not JSON', 'not json'],
    ['a tampered token', JSON.stringify({ ...INVITE, token: 'x', savedAt: NOW })],
    ['an extra path', JSON.stringify({ ...INVITE, companyId: `${C}/x`, savedAt: NOW })],
    ['no timestamp', JSON.stringify(INVITE)],
    [
      'older than a day',
      JSON.stringify({ ...INVITE, savedAt: NOW - PENDING_INVITE_MAX_AGE_MS - 1 }),
    ],
    ['from the future', JSON.stringify({ ...INVITE, savedAt: NOW + 10 * 60_000 })],
  ])('drops and clears an entry that is %s', (_l, raw) => {
    sessionStorage.setItem(PENDING_INVITE_KEY, raw);
    expect(readPendingInvite(NOW)).toBeNull();
    expect(sessionStorage.getItem(PENDING_INVITE_KEY)).toBeNull();
  });

  it('an entry removed from storage is gone, even though this page load saved it', () => {
    savePendingInvite(INVITE, NOW);
    sessionStorage.removeItem(PENDING_INVITE_KEY);
    expect(readPendingInvite(NOW)).toBeNull();
  });

  it('keeps working in memory when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    savePendingInvite(INVITE, NOW);
    expect(readPendingInvite(NOW)).toEqual(INVITE);
  });

  it('never saves an invalid invite', () => {
    savePendingInvite({ ...INVITE, token: 'short' }, NOW);
    expect(sessionStorage.length).toBe(0);
  });
});

describe('buildInviteLink (decision 6)', () => {
  it('puts the values in the fragment only', () => {
    const link = buildInviteLink('https://app.example.com', INVITE);
    const url = new URL(link);
    expect(url.origin).toBe('https://app.example.com');
    expect(url.pathname).toBe('/invite/');
    expect(url.search).toBe('');
    expect(parseInviteFragment(url.hash)).toEqual(INVITE);
  });
});
