import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import type { AuthState } from '../../auth/auth-provider';

const A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const ID = 'itemAAAAAAAAAAAAAAA1';

interface TestState {
  auth: AuthState;
  search: URLSearchParams;
  replace: ReturnType<typeof vi.fn>;
  memberships: unknown;
  membershipUids: Array<string | null>;
  /** companyId → the item's data, 'denied', 'offline', or absent. */
  items: Record<string, unknown>;
  reads: string[];
  signOut: ReturnType<typeof vi.fn>;
}
const state: TestState = vi.hoisted(() => ({
  auth: { status: 'loading' },
  search: new URLSearchParams(),
  replace: vi.fn(),
  memberships: { state: 'loading' },
  membershipUids: [],
  items: {},
  reads: [],
  signOut: vi.fn(() => Promise.resolve()),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: state.replace }),
  useSearchParams: () => state.search,
}));
vi.mock('../../auth/auth-provider', () => ({ useAuth: () => state.auth }));
vi.mock('../../auth/queries/use-terms-acceptance', () => ({
  useTermsAcceptance: () => ({ state: 'ready', accepted: true, agreedVersion: '2026-11-09' }),
}));
vi.mock('../../auth/api/auth-client', () => ({ signOutUser: state.signOut, acceptTerms: vi.fn() }));
vi.mock('../../company/queries/use-memberships', () => ({
  useMemberships: (uid: string | null) => {
    state.membershipUids.push(uid);
    return uid === null ? { state: 'loading' } : state.memberships;
  },
}));
vi.mock('../../../lib/firebase/client', () => ({ getDb: () => ({}) }));
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, ...path: string[]) => path,
  getDoc: (path: string[]) => {
    const companyId = path[1] ?? '';
    state.reads.push(companyId);
    const value = state.items[companyId];
    if (value === 'denied') {
      return Promise.reject(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    }
    if (value === 'offline') {
      return Promise.reject(Object.assign(new Error('offline'), { code: 'unavailable' }));
    }
    return Promise.resolve({ exists: () => value !== undefined, data: () => value });
  },
}));

import { PENDING_ITEM_KEY, readPendingItem, savePendingItem } from '../pending-item';
import { SCAN_MESSAGES, ScanView } from './scan-view';

const ts = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };
const item = (status = 'active') => ({
  name: 'Black ink',
  nameLower: 'black ink',
  categoryId: null,
  supplierId: null,
  locationId: null,
  custom: {},
  unit: 'each',
  precision: 0,
  quantity: 3,
  minQuantity: 4,
  reorderTarget: 12,
  lowStock: true,
  status,
  procurement: { state: 'none' },
  createdAt: ts,
  createdBy: 'aliceUid01',
  createdByName: 'Alice',
  updatedAt: ts,
  updatedBy: 'aliceUid01',
  version: 1,
});
const user = (emailVerified = true) =>
  ({ uid: 'pat', email: 'pat@example.com', emailVerified }) as never;
const verified: AuthState = { status: 'signed_in', user: user(), emailVerified: true };
const companies = (...ids: string[]) => ({
  state: 'ready',
  companies: ids.map((companyId) => ({
    companyId,
    companyName: companyId === A ? 'Harbor' : 'Other',
    role: 'employee',
    deactivated: false,
  })),
});

async function renderView() {
  const view = render(<ScanView />);
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return view;
}

beforeEach(() => {
  sessionStorage.clear();
  state.auth = verified;
  state.search = new URLSearchParams({ id: ID });
  state.replace.mockReset();
  state.signOut.mockClear();
  state.memberships = companies(A, B);
  state.membershipUids = [];
  state.items = {};
  state.reads = [];
});

describe('the label landing page /i/ (D-179)', () => {
  it('signed out: the item is kept for this tab, and sign-in is asked for', async () => {
    state.auth = { status: 'signed_out' };
    await renderView();
    expect(state.replace).toHaveBeenCalledWith('/login/');
    expect(readPendingItem()).toBe(ID);
    expect(state.reads).toEqual([]);
  });

  it('not yet verified: kept too, and on to check your email', async () => {
    state.auth = { status: 'signed_in', user: user(false), emailVerified: false };
    await renderView();
    expect(state.replace).toHaveBeenCalledWith('/check-email/');
    expect(readPendingItem()).toBe(ID);
  });

  it('opens the item in the company that holds it, and forgets the pending item', async () => {
    savePendingItem(ID);
    state.items = { [B]: item() };
    await renderView();
    expect(state.replace).toHaveBeenCalledWith(`/c/items/item/?item=${ID}&from=scan&company=${B}`);
    expect(sessionStorage.getItem(PENDING_ITEM_KEY)).toBeNull();
    expect(new Set(state.reads)).toEqual(new Set([A, B]));
  });

  it.each([
    ['no such item', {}],
    ['archived', { [A]: item('archived') }],
    ['a membership the rules refuse', { [A]: 'denied' }],
    ['malformed', { [A]: { name: 'x' } }],
  ])('%s: the one not-found screen, nothing named', async (_label, items) => {
    savePendingItem(ID);
    state.items = items;
    await renderView();
    expect(screen.getByRole('heading', { name: SCAN_MESSAGES.notFoundTitle })).toBeTruthy();
    expect(screen.getByText('Signed in as pat@example.com')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Harbor');
    expect(document.body.textContent).not.toContain('Black ink');
    expect(state.replace).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(PENDING_ITEM_KEY)).toBeNull();
  });

  it('every not-found reads the same, word for word', async () => {
    const texts: string[] = [];
    for (const items of [{}, { [A]: item('archived') }, { [A]: 'denied' }]) {
      state.items = items;
      const view = await renderView();
      texts.push(document.body.textContent);
      view.unmount();
    }
    state.search = new URLSearchParams({ id: 'bad' });
    const view = await renderView();
    texts.push(document.body.textContent);
    view.unmount();
    expect(new Set(texts).size).toBe(1);
  });

  it('a malformed ID reads nothing at all', async () => {
    state.search = new URLSearchParams({ id: '../companies' });
    await renderView();
    expect(screen.getByRole('heading', { name: SCAN_MESSAGES.notFoundTitle })).toBeTruthy();
    expect(state.membershipUids.every((uid) => uid === null)).toBe(true);
    expect(state.reads).toEqual([]);
  });

  it('only the person’s own, not deactivated, companies are asked', async () => {
    state.memberships = {
      state: 'ready',
      companies: [{ companyId: A, companyName: 'Harbor', role: 'manager', deactivated: true }],
    };
    await renderView();
    expect(state.reads).toEqual([]);
    expect(screen.getByRole('heading', { name: SCAN_MESSAGES.notFoundTitle })).toBeTruthy();
  });

  it('a failed read is the load error, not "not found"', async () => {
    state.items = { [A]: 'offline' };
    await renderView();
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeTruthy();
  });

  it('memberships that fail to load: the load error', async () => {
    state.memberships = { state: 'error' };
    await renderView();
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeTruthy();
  });

  it('while it looks: a status line', async () => {
    state.memberships = { state: 'loading' };
    await renderView();
    expect(screen.getByRole('status').textContent).toContain(SCAN_MESSAGES.opening);
  });

  it('Switch account keeps the item, so the other account comes back to it', async () => {
    await renderView();
    fireEvent.click(screen.getByRole('button', { name: SCAN_MESSAGES.switchAccount }));
    expect(state.signOut).toHaveBeenCalledWith({ keepPendingItem: true });
    expect(readPendingItem()).toBe(ID);
    expect(screen.getByRole('link', { name: SCAN_MESSAGES.myCompanies }).getAttribute('href')).toBe(
      '/companies/',
    );
  });

  it('the not-found screen has no axe violations', async () => {
    const { container } = await renderView();
    await expectNoAxeViolations(container);
  });
});
