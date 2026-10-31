import type { DocumentReference, DocumentSnapshot, Transaction } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';

import type { AuthContext } from './callable';
import { Timestamp } from 'firebase-admin/firestore';

import {
  decideAccess,
  reverifyAccessInTransaction,
  reverifyInTransaction,
  withCompanyContext,
  type CompanyContext,
} from './company-context';
import { AppError } from './errors';

const A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const alice: AuthContext = {
  uid: 'alice',
  email: 'alice@example.com',
  emailVerified: true,
  name: 'Alice',
  authTime: null,
};

const member = (overrides: Record<string, unknown> = {}) => ({
  uid: 'alice',
  role: 'manager',
  status: 'active',
  displayName: 'Alice Manager',
  ...overrides,
});

function snapshot(data: unknown): DocumentSnapshot {
  return { exists: data !== undefined, data: () => data } as unknown as DocumentSnapshot;
}

/** A fake reader that records which documents were read. */
function reader(data: unknown) {
  const paths: string[] = [];
  const read = vi.fn((ref: DocumentReference) => {
    paths.push(ref.path);
    return Promise.resolve(snapshot(data));
  });
  return { read, paths };
}

async function denial(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error('expected a denial');
}

describe('decideAccess (pure)', () => {
  it('allows an active member whose role has the capability', () => {
    expect(decideAccess(member(), 'alice', 'manage_members')).toEqual({
      ok: true,
      role: 'manager',
      displayName: 'Alice Manager',
    });
    expect(decideAccess(member({ role: 'employee' }), 'alice', 'view_inventory')).toMatchObject({
      ok: true,
      role: 'employee',
    });
  });

  it.each([
    ['no member document', undefined, 'not_member'],
    ['a null document', null, 'not_member'],
    ['status removed', member({ status: 'removed' }), 'not_active'],
    ['status missing', member({ status: undefined }), 'not_active'],
    ['status with odd casing', member({ status: 'Active' }), 'not_active'],
    ['a doc for another uid', member({ uid: 'mallory' }), 'uid_mismatch'],
    ['a doc without uid', member({ uid: undefined }), 'uid_mismatch'],
    ['an unknown role', member({ role: 'admin' }), 'role'],
    ['an owner role', member({ role: 'owner' }), 'role'],
    ['a role with odd casing', member({ role: 'Manager' }), 'role'],
    ['a missing role', member({ role: undefined }), 'role'],
  ])('denies %s', (_label, data, reason) => {
    expect(decideAccess(data, 'alice', 'view_inventory')).toEqual({ ok: false, reason });
  });

  it('denies an employee a manager-only capability', () => {
    expect(decideAccess(member({ role: 'employee' }), 'alice', 'manage_members')).toEqual({
      ok: false,
      reason: 'role',
    });
  });

  it('passes an employee provisionally for a switchable capability: the switch comes later (D-135)', () => {
    for (const capability of [
      'create_items',
      'edit_item_details',
      'configure_stock_levels',
      'create_custom_fields',
      'receive_items',
    ] as const) {
      expect(decideAccess(member({ role: 'employee' }), 'alice', capability), capability).toEqual({
        ok: true,
        role: 'employee',
        displayName: 'Alice Manager',
      });
    }
    // Never for a role that isn't one, and never for the never-switchable list.
    expect(decideAccess(member({ role: 'admin' }), 'alice', 'create_items').ok).toBe(false);
    expect(decideAccess(member({ role: 'employee' }), 'alice', 'manage_catalog').ok).toBe(false);
  });

  it('ignores any extra authority-looking fields on the member doc', () => {
    const doc = member({ role: 'employee', platformAdmin: true, isOwner: true });
    expect(decideAccess(doc, 'alice', 'manage_members')).toEqual({ ok: false, reason: 'role' });
  });
});

describe('withCompanyContext', () => {
  it('reads exactly companies/{companyId}/members/{uid} and nothing else', async () => {
    const { read, paths } = reader(member());
    const context = await withCompanyContext(alice, A, 'manage_members', read);
    expect(paths).toEqual([`companies/${A}/members/alice`]);
    expect(context).toEqual({
      companyId: A,
      uid: 'alice',
      role: 'manager',
      capability: 'manage_members',
      displayName: 'Alice Manager',
    });
  });

  it.each([
    ['empty', ''],
    ['uppercase', A.toUpperCase()],
    ['a path', `${A}/members/x`],
    ['traversal', '..'],
    ['a number', 1],
    ['undefined', undefined],
  ])('rejects a malformed company ID (%s) as INVALID_INPUT without any read', async (_l, id) => {
    const { read } = reader(member());
    const error = await denial(withCompanyContext(alice, id, 'view_inventory', read));
    expect(error.code).toBe('INVALID_INPUT');
    expect(read).not.toHaveBeenCalled();
  });

  it.each(['a/b', '', '..x/y', 'x'.repeat(129)])(
    'denies a uid that could change the document path (%j) without any read',
    async (uid) => {
      const { read } = reader(member({ uid }));
      const error = await denial(withCompanyContext({ ...alice, uid }, A, 'view_inventory', read));
      expect(error.code).toBe('PERMISSION_DENIED');
      expect(read).not.toHaveBeenCalled();
    },
  );

  it('gives every denial the same code; the reason is internal only', async () => {
    const cases = [undefined, member({ status: 'removed' }), member({ role: 'employee' })];
    const errors = await Promise.all(
      cases.map((data) =>
        denial(withCompanyContext(alice, A, 'manage_members', reader(data).read)),
      ),
    );
    expect(errors.map((e) => [e.code, e.message])).toEqual([
      ['PERMISSION_DENIED', 'PERMISSION_DENIED'],
      ['PERMISSION_DENIED', 'PERMISSION_DENIED'],
      ['PERMISSION_DENIED', 'PERMISSION_DENIED'],
    ]);
    expect(errors.map((e) => e.reason)).toEqual(['not_member', 'not_active', 'role']);
  });
});

describe('reverifyInTransaction', () => {
  const context = {
    companyId: A,
    uid: 'alice',
    role: 'manager',
    capability: 'manage_members',
    displayName: 'Alice Manager',
  } as CompanyContext;

  const tx = (data: unknown, get = vi.fn(() => Promise.resolve(snapshot(data)))) =>
    ({ get }) as unknown as Transaction;

  it('passes when the membership is unchanged, reading inside the transaction', async () => {
    const get = vi.fn(() => Promise.resolve(snapshot(member())));
    await expect(reverifyInTransaction(tx(undefined, get), context)).resolves.toBeUndefined();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['removed since the check', member({ status: 'removed' }), 'not_active'],
    ['deleted since the check', undefined, 'not_member'],
    ['demoted since the check', member({ role: 'employee' }), 'role'],
  ])('denies when the member was %s', async (_label, data, reason) => {
    const error = await denial(reverifyInTransaction(tx(data), context));
    expect([error.code, error.reason]).toEqual(['PERMISSION_DENIED', reason]);
  });

  it('denies when the role changed even if the new role still has the capability', async () => {
    const readContext = {
      ...context,
      role: 'employee',
      capability: 'view_inventory',
    } as CompanyContext;
    const error = await denial(reverifyInTransaction(tx(member({ role: 'manager' })), readContext));
    expect(error.reason).toBe('role_changed');
  });
});

describe('the transaction re-check with switches (D-135)', () => {
  const employee = {
    companyId: A,
    uid: 'alice',
    role: 'employee',
    capability: 'edit_item_details',
    displayName: 'Alice Manager',
  } as CompanyContext;
  const ts = Timestamp.fromMillis(0);
  const subscription = {
    status: 'trialing',
    trialStartedAt: ts,
    trialEndsAt: Timestamp.fromMillis(Date.now() + 86_400_000),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts,
    version: 1,
  };
  const company = (employees?: Record<string, boolean>) => ({
    name: 'Maple Hardware',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts,
    settings: {
      units: [{ label: 'each', precision: 0 }],
      allowNegativeStock: false,
      followUp: { minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 5 },
      lowStock: { digest: false },
      notificationDefaults: {},
      ...(employees === undefined ? {} : { employees }),
    },
    createdAt: ts,
    createdBy: 'alice',
    updatedAt: ts,
    version: 1,
  });
  /** A transaction that answers by path: the member, the company and its subscription. */
  const tx = (companyData: unknown, memberData: unknown = member({ role: 'employee' })) => {
    const get = vi.fn((ref: DocumentReference) => {
      if (ref.path.endsWith('/members/alice')) return Promise.resolve(snapshot(memberData));
      if (ref.path.endsWith('/billing/subscription'))
        return Promise.resolve(snapshot(subscription));
      return Promise.resolve(snapshot(companyData));
    });
    return { tx: { get } as unknown as Transaction, get };
  };

  it('plain reverifyInTransaction refuses a switchable capability: its switch would go unchecked', async () => {
    const { tx: t, get } = tx(company({ editItems: true }));
    const error = await denial(reverifyInTransaction(t, employee));
    expect([error.code, error.reason]).toEqual(['INTERNAL', 'switchable_needs_access_check']);
    expect(get).not.toHaveBeenCalled();
  });

  it('reads the member, the company and the subscription, all through the transaction', async () => {
    const { tx: t, get } = tx(company({ editItems: true }));
    await expect(reverifyAccessInTransaction(t, employee, 'write')).resolves.toMatchObject({
      editItems: true,
    });
    expect(get).toHaveBeenCalledTimes(3);
  });

  it('refuses an employee whose switch was turned off meanwhile', async () => {
    const error = await denial(
      reverifyAccessInTransaction(tx(company({ editItems: false })).tx, employee, 'write'),
    );
    expect([error.code, error.reason]).toEqual(['PERMISSION_DENIED', 'switch_off']);
  });

  it('still refuses a member demoted or removed meanwhile, before reading the company', async () => {
    const { tx: t, get } = tx(company({ editItems: true }), member({ status: 'removed' }));
    const error = await denial(reverifyAccessInTransaction(t, employee, 'write'));
    expect(error.code).toBe('PERMISSION_DENIED');
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('account operations: the member only, and no switches', async () => {
    const manager = {
      ...employee,
      role: 'manager',
      capability: 'manage_members',
    } as CompanyContext;
    const { tx: t, get } = tx(company(), member());
    await expect(reverifyAccessInTransaction(t, manager, 'account')).resolves.toBeNull();
    expect(get).toHaveBeenCalledTimes(1);
  });
});
