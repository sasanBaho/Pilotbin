import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type SnapshotLike = { exists: () => boolean; data: () => unknown };
type AuthCallback = (user: { uid: string } | null) => void;

const fb = vi.hoisted(() => ({
  authCallback: undefined as AuthCallback | undefined,
  onNext: undefined as ((snapshot: SnapshotLike) => void) | undefined,
  onError: undefined as ((error: unknown) => void) | undefined,
  docPath: [] as string[],
  onSnapshot: vi.fn(),
}));

vi.mock('../../../lib/firebase/client', () => ({
  getFirebaseAuth: () => ({}),
  getDb: () => ({}),
}));
vi.mock('firebase/auth', () => ({
  onAuthStateChanged: (_auth: unknown, cb: AuthCallback) => {
    fb.authCallback = cb;
    return () => undefined;
  },
}));
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, ...path: string[]) => {
    fb.docPath = path;
    return { path: path.join('/') };
  },
  onSnapshot: fb.onSnapshot.mockImplementation(
    (_ref: unknown, next: (s: SnapshotLike) => void, error: (e: unknown) => void) => {
      fb.onNext = next;
      fb.onError = error;
      return () => undefined;
    },
  ),
}));

import { useCompanyAccess } from './use-company-access';

const ID = '0123456789abcdef0123456789abcdef';
const snapshot = (data: unknown): SnapshotLike => ({
  exists: () => data !== undefined,
  data: () => data,
});

function signedInWith(snapshotOrError: { snapshot: SnapshotLike } | { error: unknown }) {
  const hook = renderHook(() => useCompanyAccess(ID));
  act(() => {
    fb.authCallback?.({ uid: 'alice' });
  });
  act(() => {
    if ('snapshot' in snapshotOrError) fb.onNext?.(snapshotOrError.snapshot);
    else fb.onError?.(snapshotOrError.error);
  });
  return hook.result.current;
}

beforeEach(() => {
  fb.onSnapshot.mockClear();
  fb.authCallback = undefined;
  fb.docPath = [];
});

describe('useCompanyAccess', () => {
  it('returns no_access for a null (missing/malformed) ID without touching Firestore', () => {
    const { result } = renderHook(() => useCompanyAccess(null));
    expect(result.current).toEqual({ state: 'no_access' });
    expect(fb.authCallback).toBeUndefined();
    expect(fb.onSnapshot).not.toHaveBeenCalled();
  });

  it('reads only the signed-in user’s own member doc of that company', () => {
    signedInWith({ snapshot: snapshot({ status: 'active', role: 'manager' }) });
    expect(fb.docPath).toEqual(['companies', ID, 'members', 'alice']);
  });

  it('grants access to an active member with a known role', () => {
    expect(signedInWith({ snapshot: snapshot({ status: 'active', role: 'employee' }) })).toEqual({
      state: 'active',
      companyId: ID,
      role: 'employee',
    });
  });

  it('collapses every denial reason to the same no_access result', () => {
    const outcomes = [
      signedInWith({ snapshot: snapshot(undefined) }), // no member doc (or no company)
      signedInWith({ snapshot: snapshot({ status: 'removed', role: 'employee' }) }),
      signedInWith({ snapshot: snapshot({ status: 'active', role: 'admin' }) }), // unknown role
      signedInWith({ error: { code: 'permission-denied' } }), // what rules return for both
      signedInWith({ error: { code: 'not-found' } }),
    ];
    for (const outcome of outcomes) expect(outcome).toEqual({ state: 'no_access' });
  });

  it('treats a signed-out user as no_access', () => {
    const { result } = renderHook(() => useCompanyAccess(ID));
    act(() => {
      fb.authCallback?.(null);
    });
    expect(result.current).toEqual({ state: 'no_access' });
    expect(fb.onSnapshot).not.toHaveBeenCalled();
  });

  it('reports transient failures as a generic error, not as no_access', () => {
    expect(signedInWith({ error: { code: 'unavailable' } })).toEqual({ state: 'error' });
  });

  it('revokes access live when the member is removed', () => {
    const { result } = renderHook(() => useCompanyAccess(ID));
    act(() => {
      fb.authCallback?.({ uid: 'alice' });
    });
    act(() => {
      fb.onNext?.(snapshot({ status: 'active', role: 'manager' }));
    });
    expect(result.current.state).toBe('active');
    act(() => {
      fb.onNext?.(snapshot({ status: 'removed', role: 'manager' }));
    });
    expect(result.current).toEqual({ state: 'no_access' });
  });
});
