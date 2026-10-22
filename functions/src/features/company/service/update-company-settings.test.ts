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
