import { fixedClock, type OperationClass } from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./admin', () => ({
  db: () => ({ doc: (path: string) => ({ path, collection: () => ({}) }) }),
}));
/** What a plain (non-transaction) read of billing/subscription and the company returns here. */
const stored: { data: unknown; company: unknown } = vi.hoisted(() => ({
  data: undefined,
  company: undefined,
}));
vi.mock('./repo', () => ({
  companyCollection: (_context: unknown, name: string) => ({
    doc: (id: string) => ({
      path: `companies/x/${name}/${id}`,
      get: () => Promise.resolve({ exists: stored.data !== undefined, data: () => stored.data }),
    }),
  }),
  companyDoc: () => ({
    path: 'companies/x',
    get: () =>
      Promise.resolve({ exists: stored.company !== undefined, data: () => stored.company }),
  }),
}));

import type { CompanyContext } from './company-context';
import { resolverEntitlement } from './callable';
import { assertEntitlement, checkCompanyAccess } from './entitlement';
import { AppError } from './errors';

const NOW = new Date('2026-10-20T12:00:00Z');
const clock = fixedClock(NOW);
const context = {
  companyId: 'x',
  uid: 'ada',
  role: 'manager',
  capability: 'view_inventory',
} as unknown as CompanyContext;
/** An employee calling a switchable operation (D-135). */
const employeeContext = (capability: string) =>
  ({ companyId: 'x', uid: 'bob', role: 'employee', capability }) as unknown as CompanyContext;
const ts = (ms: number) => Timestamp.fromMillis(ms);

function subscription(overrides: Record<string, unknown> = {}) {
  return {
    status: 'trialing',
    trialStartedAt: ts(NOW.getTime() - 1000),
    trialEndsAt: ts(NOW.getTime() + 60_000),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(NOW.getTime()),
    version: 1,
    ...overrides,
  };
}

/** The company document (D-120): its status counts as well as the subscription. */
function company(status = 'active', employees?: Record<string, boolean>) {
  return {
    name: 'Maple Hardware',
    timezone: 'America/Toronto',
    status,
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts(0),
    settings: {
      units: [{ label: 'each', precision: 0 }],
      allowNegativeStock: false,
      followUp: { minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 5 },
      lowStock: { digest: false },
      notificationDefaults: {},
      ...(employees === undefined ? {} : { employees }),
    },
    createdAt: ts(0),
    createdBy: 'ada',
    updatedAt: ts(0),
    version: 1,
  };
}

const reader = (data: unknown, companyData: unknown = company()) =>
  vi.fn((ref: { path: string }) => {
    // null: no company document at all.
    const d = ref.path === 'companies/x' ? (companyData ?? undefined) : data;
    return Promise.resolve({ exists: d !== undefined, data: () => d }) as never;
  });

async function outcome(cls: OperationClass, data: unknown, companyData: unknown = company()) {
  try {
    await assertEntitlement(context, cls, { read: reader(data, companyData), clock });
    return 'allowed';
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

describe('assertEntitlement (D-059)', () => {
  it('allows a write while the trial runs', async () => {
    expect(await outcome('write', subscription())).toBe('allowed');
  });

  it('refuses a write once the trial has ended, also before the scheduler marks it', async () => {
    expect(await outcome('write', subscription({ trialEndsAt: ts(NOW.getTime()) }))).toBe(
      'ENTITLEMENT_READ_ONLY',
    );
    expect(await outcome('write', subscription({ status: 'trial_expired' }))).toBe(
      'ENTITLEMENT_READ_ONLY',
    );
  });

  it('still allows reads and exports when read-only', async () => {
    const expired = subscription({ status: 'trial_expired' });
    expect(await outcome('read', expired)).toBe('allowed');
    expect(await outcome('export', expired)).toBe('allowed');
  });

  it('blocks everything but export and account when suspended', async () => {
    const suspended = subscription({ status: 'suspended' });
    expect(await outcome('write', suspended)).toBe('ENTITLEMENT_BLOCKED');
    expect(await outcome('read', suspended)).toBe('ENTITLEMENT_BLOCKED');
    expect(await outcome('export', suspended)).toBe('allowed');
  });

  it('fails closed on a missing or malformed subscription', async () => {
    expect(await outcome('write', undefined)).toBe('INTERNAL');
    expect(await outcome('write', subscription({ status: 'free_forever' }))).toBe('INTERNAL');
  });

  it('a deactivated company is read-only: reads and lifecycle run, writes are refused (D-120)', async () => {
    const deactivated = company('deactivated');
    expect(await outcome('write', subscription(), deactivated)).toBe('ENTITLEMENT_READ_ONLY');
    expect(await outcome('read', subscription(), deactivated)).toBe('allowed');
    expect(await outcome('lifecycle', subscription(), deactivated)).toBe('allowed');
    expect(await outcome('account', subscription(), deactivated)).toBe('allowed');
  });

  it('suspended wins over deactivated: lifecycle is refused as blocked (D-120)', async () => {
    const suspended = subscription({ status: 'suspended' });
    expect(await outcome('lifecycle', suspended, company('deactivated'))).toBe(
      'ENTITLEMENT_BLOCKED',
    );
    expect(await outcome('lifecycle', suspended)).toBe('ENTITLEMENT_BLOCKED');
    expect(await outcome('lifecycle', subscription({ status: 'trial_expired' }))).toBe('allowed');
  });

  it('fails closed on a missing or malformed company (D-120)', async () => {
    expect(await outcome('write', subscription(), null)).toBe('INTERNAL');
    expect(await outcome('write', subscription(), company('paused'))).toBe('INTERNAL');
  });

  it('never reads for account operations', async () => {
    const read = reader(undefined);
    await assertEntitlement(context, 'account', { read, clock });
    expect(read).not.toHaveBeenCalled();
  });
});

describe('resolverEntitlement: the production wrapper step (D-059)', () => {
  it('refuses a write in a read-only company and allows it while the trial runs', async () => {
    stored.company = company();
    stored.data = subscription({ status: 'trial_expired' });
    await expect(resolverEntitlement.check(context, 'write')).rejects.toMatchObject({
      code: 'ENTITLEMENT_READ_ONLY',
    });
    stored.data = subscription({ trialEndsAt: ts(Date.now() + 60 * 60 * 1000) });
    await expect(resolverEntitlement.check(context, 'write')).resolves.toBeUndefined();
  });

  it('fails closed without a subscription', async () => {
    stored.data = undefined;
    await expect(resolverEntitlement.check(context, 'write')).rejects.toMatchObject({
      code: 'INTERNAL',
    });
  });
});

describe('employee switches in the entitlement step (D-135)', () => {
  const run = async (ctx: CompanyContext, cls: OperationClass, companyData: unknown) => {
    try {
      return await checkCompanyAccess(ctx, cls, {
        read: reader(subscription(), companyData),
        clock,
      });
    } catch (error) {
      if (error instanceof AppError) return error.code;
      throw error;
    }
  };

  it('nothing stored: the defaults decide, and the switches come back for the operation', async () => {
    expect(await run(employeeContext('create_items'), 'write', company())).toMatchObject({
      addItems: true,
      editItems: false,
    });
    expect(await run(employeeContext('edit_item_details'), 'write', company())).toBe(
      'PERMISSION_DENIED',
    );
  });

  it.each([
    ['create_items', 'addItems'],
    ['edit_item_details', 'editItems'],
    ['configure_stock_levels', 'setStockLevels'],
    ['create_custom_fields', 'addCustomFields'],
    ['receive_items', 'receiveDeliveries'],
  ])('%s: an employee is allowed with %s on and refused with it off', async (capability, key) => {
    const on = await run(employeeContext(capability), 'write', company('active', { [key]: true }));
    expect(on).toMatchObject({ [key]: true });
    expect(
      await run(employeeContext(capability), 'write', company('active', { [key]: false })),
    ).toBe('PERMISSION_DENIED');
  });

  it('a manager is never limited by a switch', async () => {
    const managerOn = {
      ...employeeContext('edit_item_details'),
      role: 'manager',
    } as CompanyContext;
    expect(await run(managerOn, 'write', company('active', { editItems: false }))).toMatchObject({
      editItems: false,
    });
  });

  it('a switch that is off is a permission denial, decided before the access mode', async () => {
    const off = company('deactivated', { addItems: false });
    expect(await run(employeeContext('create_items'), 'write', off)).toBe('PERMISSION_DENIED');
    const on = company('deactivated', { addItems: true });
    expect(await run(employeeContext('create_items'), 'write', on)).toBe('ENTITLEMENT_READ_ONLY');
  });

  it('an account operation never holds a switchable capability (INTERNAL, no reads)', async () => {
    const read = vi.fn();
    await expect(
      checkCompanyAccess(employeeContext('create_items'), 'account', { read, clock }),
    ).rejects.toMatchObject({ code: 'INTERNAL' });
    expect(read).not.toHaveBeenCalled();
    expect(await checkCompanyAccess(context, 'account', { read, clock })).toBeNull();
  });
});
