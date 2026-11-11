import { readFileSync } from 'node:fs';

import { DEFAULT_COMPANY_SETTINGS, fixedClock, type CompanyId } from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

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

import type { CompanyContext } from '../../../core/company-context';
import { updateNotificationSettings } from './settings';

const CID: CompanyId = 'a'.repeat(32);
const ts = (ms: number) => Timestamp.fromMillis(ms);
const alice = {
  companyId: CID,
  uid: 'alice',
  role: 'manager',
  capability: 'manage_settings',
  displayName: 'Alice',
} as unknown as CompanyContext;
const deps = { clock: fixedClock(new Date('2026-11-10T15:00:00Z')) };
const REQ = '10000000-0000-4000-8000-000000000001';
const settings = () => store.docs.get(`users/alice/notificationSettings/${CID}`);
const audits = () =>
  [...store.docs.entries()].filter(([p]) => p.includes('/auditLog/')).map(([, d]) => d);

beforeEach(() => {
  store.docs.clear();
  const seed = JSON.parse(
    readFileSync(new URL('../../../../../scripts/seed/config.json', import.meta.url), 'utf8'),
  ) as Record<string, Record<string, unknown>>;
  store.docs.set('platformConfig/global', {
    ...seed['platformConfig/global'],
    updatedAt: ts(0),
    updatedBy: 's',
  });
  store.docs.set(`companies/${CID}/members/alice`, {
    uid: 'alice',
    role: 'manager',
    status: 'active',
    displayName: 'Alice',
  });
  store.docs.set(`companies/${CID}`, {
    name: 'Bakery Co',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'read_only',
    accessModeUpdatedAt: ts(0),
    settings: { ...DEFAULT_COMPANY_SETTINGS, units: [{ label: 'each', precision: 0 }] },
    createdAt: ts(0),
    createdBy: 'alice',
    updatedAt: ts(0),
    version: 1,
  });
  store.docs.set(`companies/${CID}/billing/subscription`, {
    status: 'trial_expired',
    trialStartedAt: ts(0),
    trialEndsAt: ts(0),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(0),
    version: 1,
  });
});

describe('updateNotificationSettings (D-180 §4)', () => {
  it('off: saved for this person and company, audited without an address (read-only company too)', async () => {
    expect(
      await updateNotificationSettings(alice, { stockAlerts: 'off', requestId: REQ }, deps),
    ).toEqual({
      stockAlerts: 'off',
    });
    expect(settings()).toMatchObject({ email: { stockAlerts: 'off' }, version: 1 });
    expect(audits()).toHaveLength(1);
    expect(audits()[0]).toMatchObject({
      action: 'notifications.settings_updated',
      actorUid: 'alice',
      metadata: { stockAlerts: 'off', before: 'immediate' },
    });
    expect(JSON.stringify(audits()[0])).not.toContain('@');
  });

  it('back on: the version moves on; the same choice again writes nothing', async () => {
    await updateNotificationSettings(alice, { stockAlerts: 'off', requestId: REQ }, deps);
    await updateNotificationSettings(alice, { stockAlerts: 'immediate', requestId: REQ }, deps);
    expect(settings()).toMatchObject({ email: { stockAlerts: 'immediate' }, version: 2 });
    const writes = store.committed.length;
    await updateNotificationSettings(alice, { stockAlerts: 'immediate', requestId: REQ }, deps);
    expect(store.committed.length).toBe(writes);
  });

  it('a manager removed meanwhile is refused, nothing written', async () => {
    store.docs.set(`companies/${CID}/members/alice`, {
      uid: 'alice',
      role: 'manager',
      status: 'removed',
      displayName: 'Alice',
    });
    await expect(
      updateNotificationSettings(alice, { stockAlerts: 'off', requestId: REQ }, deps),
    ).rejects.toThrow();
    expect(settings()).toBeUndefined();
  });
});
