import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

/**
 * updateCompanySettings writes only its own fields, with dotted paths (D-075): never the whole
 * settings object, so it can't overwrite a unit that createItem's "Other" added meanwhile.
 */
const store = vi.hoisted((): FakeStore => ({
  docs: new Map(),
  committed: [],
  attempts: 0,
  reads: [],
  autoId: 0,
}));
vi.mock('../../../core/admin', async () => {
  const kit = await import('../../../core/fake-firestore.testkit');
  return kit.fakeAdmin(store);
});

import { fixedClock } from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';

import type { CompanyContext } from '../../../core/company-context';
import { updateCompanySettings } from './update-company-settings';

const CID = '0123456789abcdef0123456789abcdef';
const NOW = new Date('2026-10-22T12:00:00Z');
const ts = (ms: number) => Timestamp.fromMillis(ms);
const context = {
  companyId: CID,
  uid: 'alice',
  role: 'manager',
  capability: 'manage_settings',
  displayName: 'Alice',
} as unknown as CompanyContext;
const deps = { clock: fixedClock(NOW), writeAudit: vi.fn() };

beforeEach(() => {
  store.docs.clear();
  store.committed.length = 0;
  store.docs.set(`companies/${CID}/members/alice`, {
    uid: 'alice',
    role: 'manager',
    status: 'active',
    displayName: 'Alice',
  });
  store.docs.set(`companies/${CID}/billing/subscription`, {
    status: 'trialing',
    trialStartedAt: ts(0),
    trialEndsAt: ts(NOW.getTime() + 60_000),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(0),
    version: 1,
  });
  store.docs.set(`companies/${CID}`, {
    name: 'Maple Hardware',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts(0),
    settings: {
      units: [{ label: 'each', precision: 0 }],
      allowNegativeStock: false,
      followUp: { minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 5 },
      lowStock: { digest: false },
      notificationDefaults: {},
    },
    createdAt: ts(0),
    createdBy: 'alice',
    updatedAt: ts(0),
    version: 1,
  });
});

describe('updateCompanySettings write shape', () => {
  it('only dotted paths for the changed settings, plus version and updatedAt', async () => {
    await updateCompanySettings(
      context,
      {
        companyId: CID,
        expectedVersion: 1,
        changes: {
          allowNegativeStock: true,
          followUp: { minDaysBeforeFirst: 2, minDaysBetween: 1, maxPerRequest: 5 },
        },
      },
      '00000000-0000-4000-8000-0000000000aa',
      deps,
    );
    const writes = store.committed.filter((w) => w.path === `companies/${CID}`);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.op).toBe('update');
    expect(Object.keys(writes[0]?.data ?? {}).sort()).toEqual([
      'settings.allowNegativeStock',
      'settings.followUp',
      'updatedAt',
      'version',
    ]);
    // The unit list was not written, so it is as it was.
    expect(
      (store.docs.get(`companies/${CID}`) as { settings: { units: unknown } }).settings.units,
    ).toEqual([{ label: 'each', precision: 0 }]);
  });
});

describe('what employees can do (D-135)', () => {
  const SERVER_REQ = '00000000-0000-4000-8000-0000000000aa';
  const ALL = {
    addItems: true,
    editItems: false,
    setStockLevels: true,
    addCustomFields: true,
    receiveDeliveries: true,
  };
  const save = (
    employees: typeof ALL & { seeItemCosts?: boolean },
    expectedVersion = 1,
    as = context,
  ) =>
    updateCompanySettings(
      as,
      { companyId: CID, expectedVersion, changes: { employees } },
      SERVER_REQ,
      deps,
    );
  const company = () =>
    store.docs.get(`companies/${CID}`) as { settings: Record<string, unknown>; version: number };
  const code = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return 'ok';
    } catch (error) {
      return (error as { code?: string }).code;
    }
  };

  beforeEach(() => {
    deps.writeAudit.mockReset();
  });

  it('a change stores all six keys at settings.employees, versioned, with one audit key per changed switch', async () => {
    expect(await save({ ...ALL, editItems: true, receiveDeliveries: false })).toEqual({
      version: 2,
      changed: true,
    });
    const write = store.committed.find((w) => w.path === `companies/${CID}`);
    expect(Object.keys(write?.data ?? {}).sort()).toEqual([
      'settings.employees',
      'updatedAt',
      'version',
    ]);
    expect(company().settings['employees']).toEqual({
      ...ALL,
      editItems: true,
      receiveDeliveries: false,
      seeItemCosts: false,
    });
    expect(deps.writeAudit).toHaveBeenCalledWith(
      expect.anything(),
      context,
      expect.objectContaining({
        action: 'company.settings_updated',
        metadata: {
          changedFields: 'employees',
          employees_editItems: 'on',
          employees_receiveDeliveries: 'off',
        },
      }),
    );
  });

  it('nothing stored reads as the defaults: saving the defaults is no change, and writes nothing', async () => {
    expect(await save(ALL)).toEqual({ version: 1, changed: false });
    expect(store.committed).toEqual([]);
    expect(company().settings['employees']).toBeUndefined();
    expect(deps.writeAudit).not.toHaveBeenCalled();
  });

  it('a stale version is refused when something would change', async () => {
    expect(await code(save({ ...ALL, addItems: false }, 7))).toBe('STALE_VERSION');
    expect(store.committed).toEqual([]);
  });

  it('an employee is refused, nothing written', async () => {
    store.docs.set(`companies/${CID}/members/bob`, {
      uid: 'bob',
      role: 'employee',
      status: 'active',
      displayName: 'Bob',
    });
    const bob = { ...context, uid: 'bob', role: 'employee' } as CompanyContext;
    expect(await code(save({ ...ALL, editItems: true }, 1, bob))).toBe('PERMISSION_DENIED');
    expect(store.committed).toEqual([]);
  });

  it('read-only (deactivated): refused, nothing written', async () => {
    const doc = company() as Record<string, unknown>;
    store.docs.set(`companies/${CID}`, { ...doc, status: 'deactivated' });
    expect(await code(save({ ...ALL, editItems: true }))).toBe('ENTITLEMENT_READ_ONLY');
    expect(store.committed).toEqual([]);
  });
});

describe('"See item costs" and the currency (D-136 A3)', () => {
  const SERVER_REQ = '00000000-0000-4000-8000-0000000000aa';
  const FIVE = {
    addItems: true,
    editItems: false,
    setStockLevels: true,
    addCustomFields: true,
    receiveDeliveries: true,
  };
  const save = (changes: Record<string, unknown>, expectedVersion = 1) =>
    updateCompanySettings(context, { companyId: CID, expectedVersion, changes }, SERVER_REQ, deps);
  const company = () =>
    store.docs.get(`companies/${CID}`) as { settings: Record<string, unknown>; version: number };
  const lastMetadata = () =>
    (deps.writeAudit.mock.calls.at(-1)?.[2] as { metadata: Record<string, unknown> }).metadata;

  beforeEach(() => {
    deps.writeAudit.mockReset();
  });

  it('turning "See item costs" on and off: stored with the five, audited on and off', async () => {
    expect(await save({ employees: { ...FIVE, seeItemCosts: true } })).toEqual({
      version: 2,
      changed: true,
    });
    expect(company().settings['employees']).toEqual({ ...FIVE, seeItemCosts: true });
    expect(lastMetadata()).toEqual({ changedFields: 'employees', employees_seeItemCosts: 'on' });
    await save({ employees: { ...FIVE, seeItemCosts: false } }, 2);
    expect(company().settings['employees']).toEqual({ ...FIVE, seeItemCosts: false });
    expect(lastMetadata()).toEqual({ changedFields: 'employees', employees_seeItemCosts: 'off' });
  });

  it('a save without the sixth (a web app older than A3) keeps it as it is', async () => {
    await save({ employees: { ...FIVE, seeItemCosts: true } });
    expect(await save({ employees: { ...FIVE, addItems: false } }, 2)).toEqual({
      version: 3,
      changed: true,
    });
    expect(company().settings['employees']).toEqual({
      ...FIVE,
      addItems: false,
      seeItemCosts: true,
    });
    expect(lastMetadata()).toEqual({ changedFields: 'employees', employees_addItems: 'off' });
    // ...and the same five again with nothing else is no change.
    expect(await save({ employees: { ...FIVE, addItems: false } }, 3)).toEqual({
      version: 3,
      changed: false,
    });
  });

  it('the currency: stored as a code, audited from and to (codes, never amounts)', async () => {
    expect(await save({ currency: 'CAD' })).toEqual({ version: 2, changed: true });
    const write = store.committed.find((w) => w.path === `companies/${CID}`);
    expect(Object.keys(write?.data ?? {}).sort()).toEqual([
      'settings.currency',
      'updatedAt',
      'version',
    ]);
    expect(company().settings['currency']).toBe('CAD');
    expect(lastMetadata()).toEqual({
      changedFields: 'currency',
      currencyFrom: 'USD',
      currencyTo: 'CAD',
    });
  });

  it('USD over nothing stored is no change; an unknown code is refused by the schema', async () => {
    expect(await save({ currency: 'USD' })).toEqual({ version: 1, changed: false });
    expect(store.committed).toEqual([]);
    const { updateCompanySettingsInputSchema } = await import('@pilotbin/shared');
    expect(
      updateCompanySettingsInputSchema.safeParse({
        companyId: CID,
        expectedVersion: 1,
        changes: { currency: 'JPY' },
      }).success,
    ).toBe(false);
  });

  it('a stale version is refused for a currency change', async () => {
    try {
      await save({ currency: 'EUR' }, 9);
      expect.unreachable();
    } catch (error) {
      expect((error as { code?: string }).code).toBe('STALE_VERSION');
    }
    expect(store.committed).toEqual([]);
  });
});
