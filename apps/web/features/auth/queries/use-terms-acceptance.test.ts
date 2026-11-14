import { TERMS_VERSION } from '@pilotbin/shared';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = { next: (snapshot: unknown) => void; refuse: () => void };
const fs = vi.hoisted(() => ({ listeners: [] as Listener[], paths: [] as string[], epoch: 1 }));

vi.mock('../../../lib/firebase/client', () => ({ getDb: () => 'db' }));
vi.mock('../auth-provider', () => ({ useTokenEpoch: () => fs.epoch }));
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, ...path: string[]) => path.join('/'),
  onSnapshot: (path: string, next: (snapshot: unknown) => void, refuse: () => void) => {
    fs.paths.push(path);
    fs.listeners.push({ next, refuse });
    return () => undefined;
  },
}));

import { termsFromProfile, useTermsAcceptance } from './use-terms-acceptance';

const snapshot = (data: unknown) => ({ data: () => data });

beforeEach(() => {
  fs.listeners = [];
  fs.paths = [];
  fs.epoch = 1;
});

describe('termsFromProfile (D-171)', () => {
  it('agreed only to the version in force', () => {
    expect(termsFromProfile({ termsVersion: TERMS_VERSION })).toEqual({
      accepted: true,
      agreedVersion: TERMS_VERSION,
    });
    expect(termsFromProfile({ termsVersion: '2020-01-01' })).toEqual({
      accepted: false,
      agreedVersion: '2020-01-01',
    });
  });

  it.each([
    ['no profile yet', undefined],
    ['a profile without an agreement', { displayName: 'Ada' }],
    ['a non-string version', { termsVersion: 20261109 }],
    // The staging test of 2026-11-14: the version deleted, the time and method left behind.
    // Only the version counts, so this is "never agreed" (the first-time screen), not agreed.
    [
      'a deleted version, with its time and method still there',
      { termsAcceptedAt: { seconds: 1, nanoseconds: 0 }, termsAcceptedVia: 'signup' },
    ],
  ])('%s: not agreed', (_label, data) => {
    expect(termsFromProfile(data)).toEqual({ accepted: false, agreedVersion: null });
  });
});

describe('useTermsAcceptance', () => {
  it('listens to the user’s own profile, live', () => {
    const hook = renderHook(() => useTermsAcceptance('ada'));
    expect(fs.paths).toEqual(['users/ada']);
    expect(hook.result.current).toEqual({ state: 'loading' });
    act(() => {
      fs.listeners[0]?.next(snapshot({ termsVersion: '2020-01-01' }));
    });
    expect(hook.result.current).toMatchObject({ state: 'ready', accepted: false });
    act(() => {
      fs.listeners[0]?.next(snapshot({ termsVersion: TERMS_VERSION }));
    });
    expect(hook.result.current).toMatchObject({ state: 'ready', accepted: true });
  });

  it('no uid: reads nothing', () => {
    renderHook(() => useTermsAcceptance(null));
    expect(fs.paths).toEqual([]);
  });

  it('refused with an old token: listens again once a newer one arrives (D-170)', () => {
    const hook = renderHook(() => useTermsAcceptance('ada'));
    act(() => {
      fs.listeners[0]?.refuse();
    });
    expect(hook.result.current).toEqual({ state: 'error' });
    fs.epoch = 2;
    hook.rerender();
    expect(fs.paths).toEqual(['users/ada', 'users/ada']);
  });
});
