import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = { next: (snapshot: unknown) => void; refuse: () => void; closed: boolean };
const fs = vi.hoisted(() => ({ listeners: [] as Listener[], epoch: 1 }));

vi.mock('../../../lib/firebase/client', () => ({ getDb: () => 'db' }));
vi.mock('../../auth/auth-provider', () => ({ useTokenEpoch: () => fs.epoch }));
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...path: string[]) => path.join('/'),
  onSnapshot: (_ref: unknown, next: (snapshot: unknown) => void, refuse: () => void) => {
    const listener = { next, refuse, closed: false };
    fs.listeners.push(listener);
    return () => {
      listener.closed = true;
    };
  },
}));

import { companiesFromMirrors, useMemberships } from './use-memberships';

const A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const joinedAt = { seconds: 1, nanoseconds: 0, toMillis: () => 1000 };
const mirror = (companyId: string, overrides: Record<string, unknown> = {}) => ({
  id: companyId,
  data: {
    companyId,
    companyName: 'Maple Hardware',
    role: 'manager',
    status: 'active',
    joinedAt,
    ...overrides,
  },
});

describe('companiesFromMirrors', () => {
  it('lists active memberships, sorted by name', () => {
    expect(
      companiesFromMirrors([
        mirror(A, { companyName: 'Zed Tools', role: 'employee' }),
        mirror(B, { companyName: 'Acme' }),
      ]),
    ).toEqual([
      { companyId: B, companyName: 'Acme', role: 'manager', deactivated: false },
      { companyId: A, companyName: 'Zed Tools', role: 'employee', deactivated: false },
    ]);
  });

  it('keeps a deactivated company, marked (D-120)', () => {
    expect(companiesFromMirrors([mirror(A, { companyStatus: 'deactivated' })])).toEqual([
      expect.objectContaining({ companyId: A, deactivated: true }),
    ]);
    expect(companiesFromMirrors([mirror(A, { companyStatus: 'active' })])).toEqual([
      expect.objectContaining({ deactivated: false }),
    ]);
  });

  it.each([
    ['a removed membership', mirror(A, { status: 'removed' })],
    ['an unknown role', mirror(A, { role: 'owner' })],
    ['a document ID that differs from companyId', { ...mirror(A), id: B }],
    ['a malformed company ID', mirror('acme')],
    ['an extra field', mirror(A, { isAdmin: true })],
    ['a missing name', mirror(A, { companyName: undefined })],
    ['not an object', { id: A, data: null }],
  ])('drops %s', (_label, doc) => {
    expect(companiesFromMirrors([doc])).toEqual([]);
  });
});

// D-170: a listener the rules refused (an old ID token) is opened again for a newer token.
describe('useMemberships after a refusal', () => {
  const empty = { docs: [] };
  const last = () => fs.listeners[fs.listeners.length - 1];

  beforeEach(() => {
    fs.listeners = [];
    fs.epoch = 1;
  });

  it('shows the error, then listens again once a newer token arrives', () => {
    const hook = renderHook(() => useMemberships('ada'));
    act(() => {
      last()?.refuse();
    });
    expect(hook.result.current).toEqual({ state: 'error' });
    expect(fs.listeners).toHaveLength(1);

    fs.epoch = 2;
    hook.rerender();
    expect(fs.listeners).toHaveLength(2);
    expect(fs.listeners[0]?.closed).toBe(true);
    expect(hook.result.current).toEqual({ state: 'loading' });
    act(() => {
      last()?.next(empty);
    });
    expect(hook.result.current).toEqual({ state: 'ready', companies: [] });
  });

  it('a refusal that arrives after a newer token listens again at once', () => {
    const hook = renderHook(() => useMemberships('ada'));
    fs.epoch = 2;
    hook.rerender();
    expect(fs.listeners).toHaveLength(1); // nothing failed: no new listener
    act(() => {
      last()?.refuse(); // opened with the old token
    });
    expect(fs.listeners).toHaveLength(2);
    expect(hook.result.current).toEqual({ state: 'loading' });
  });

  it('never loops: refused again with the same token, it stays an error', () => {
    const hook = renderHook(() => useMemberships('ada'));
    act(() => {
      last()?.refuse();
    });
    fs.epoch = 2;
    hook.rerender();
    act(() => {
      last()?.refuse();
    });
    hook.rerender();
    hook.rerender();
    expect(fs.listeners).toHaveLength(2);
    expect(hook.result.current).toEqual({ state: 'error' });
  });

  it('a working listener is left alone when the token changes', () => {
    const hook = renderHook(() => useMemberships('ada'));
    act(() => {
      last()?.next(empty);
    });
    fs.epoch = 2;
    hook.rerender();
    expect(fs.listeners).toHaveLength(1);
    expect(hook.result.current).toEqual({ state: 'ready', companies: [] });
  });
});
