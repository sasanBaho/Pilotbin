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
import { getSmsAlertSettings, updateSmsAlertSettings } from './sms-company';

/**
 * The company's texts (D-202): on or off, "All managers" or one or two chosen people, the team's
 * statuses without anyone's number. Managers; turning off works read-only, turning on doesn't.
 */
const CID: CompanyId = 'a'.repeat(32);
const NOW = new Date('2026-11-22T15:00:00Z');
const ts = (ms: number) => Timestamp.fromMillis(ms);
const alice = {
  companyId: CID,
  uid: 'alice',
  role: 'manager',
  capability: 'manage_settings',
  displayName: 'Alice',
} as unknown as CompanyContext;
const REQ = '10000000-0000-4000-8000-000000000001';
const SEED = JSON.parse(
  readFileSync(new URL('../../../../../scripts/seed/config.json', import.meta.url), 'utf8'),
) as Record<string, Record<string, unknown>>;
const deps = { clock: fixedClock(NOW) };
const company = () => store.docs.get(`companies/${CID}`) as Record<string, unknown>;
const smsAlerts = () => (company()['settings'] as Record<string, unknown>)['smsAlerts'];
const audits = () =>
  [...store.docs.entries()].filter(([p]) => p.includes('/auditLog/')).map(([, d]) => d);

function member(uid: string, name: string, role: string, status = 'active') {
  store.docs.set(`companies/${CID}/members/${uid}`, {
    uid,
    email: `${uid}@example.com`,
    displayName: name,
    role,
    status,
    joinedAt: ts(0),
    invitedBy: null,
  });
}
function phone(uid: string, number: string, choice: 'on' | 'off' | null) {
  store.docs.set(`users/${uid}/private/sms`, {
    phone: number,
    verifiedAt: ts(0),
    consent: { version: 'sms-2026-11-10', text: 'Text me…', at: ts(0) },
    updatedAt: ts(0),
  });
  if (choice !== null) {
    store.docs.set(`users/${uid}/notificationSettings/${CID}`, {
      email: { stockAlerts: 'immediate' },
      sms: { stockAlerts: choice },
      updatedAt: ts(0),
      version: 1,
    });
  }
}

function seed({ smsOn = true, planId = 'ultra', status = 'active' } = {}) {
  store.docs.clear();
  const config = SEED['platformConfig/global'] as Record<string, unknown>;
  store.docs.set('platformConfig/global', {
    ...config,
    featureFlags: { ...(config['featureFlags'] as object), smsAlerts: smsOn },
    sms: { fromNumber: '+18885550100' },
    updatedAt: ts(0),
    updatedBy: 's',
  });
  for (const plan of ['trial', 'starter', 'ultra', 'premium']) {
    store.docs.set(`plans/${plan}`, { ...SEED[`plans/${plan}`], updatedAt: ts(0), updatedBy: 's' });
  }
  store.docs.set(`companies/${CID}`, {
    name: 'Bakery Co',
    timezone: 'America/Toronto',
    status: 'active',
    planId,
    accessMode: 'full',
    accessModeUpdatedAt: ts(0),
    settings: { ...DEFAULT_COMPANY_SETTINGS, units: [{ label: 'each', precision: 0 }] },
    createdAt: ts(0),
    createdBy: 'alice',
    updatedAt: ts(0),
    version: 3,
  });
  store.docs.set(`companies/${CID}/billing/subscription`, {
    status,
    trialStartedAt: ts(0),
    trialEndsAt: ts(0),
    planId,
    currentPeriodEnd: ts(NOW.getTime() + 20 * 86_400_000),
    cancelAtPeriodEnd: false,
    provider: 'stripe',
    updatedAt: ts(0),
    version: 1,
  });
  member('alice', 'Alice', 'manager');
  member('carol', 'Carol', 'manager');
  member('bob', 'Bob', 'employee');
  member('dee', 'Dee', 'employee');
  member('eve', 'Eve', 'employee', 'removed');
  phone('alice', '+14165550123', 'on');
  phone('bob', '+14165550124', 'on');
  store.docs.set('smsOptOuts/+14165550124', {
    status: 'opted_out',
    keyword: 'stop',
    changedAt: ts(0),
  });
  phone('dee', '+14165550125', null);
}

beforeEach(() => {
  seed();
});

describe('getSmsAlertSettings (D-202)', () => {
  it('off until a manager turns it on; the team with a status each, managers first, no number', async () => {
    const result = await getSmsAlertSettings(alice);
    expect(result).toEqual({
      available: true,
      onPlan: true,
      enabled: false,
      mode: 'managers',
      recipients: [],
      team: [
        { uid: 'alice', name: 'Alice', role: 'manager', status: 'on' },
        { uid: 'carol', name: 'Carol', role: 'manager', status: 'no_phone' },
        // Bob replied STOP; Dee has a number but hasn't turned texts on here.
        { uid: 'bob', name: 'Bob', role: 'employee', status: 'off' },
        { uid: 'dee', name: 'Dee', role: 'employee', status: 'no_phone' },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('555');
  });

  it('the plan and the switch, as they are', async () => {
    seed({ planId: 'starter', smsOn: false });
    expect(await getSmsAlertSettings(alice)).toMatchObject({ available: false, onPlan: false });
  });
});

describe('updateSmsAlertSettings (D-202)', () => {
  it('on for all managers: stored on the company with who and when, audited; again changes nothing', async () => {
    expect(
      await updateSmsAlertSettings(
        alice,
        { enabled: true, mode: 'managers', recipients: [], requestId: REQ },
        deps,
      ),
    ).toEqual({ changed: true });
    expect(smsAlerts()).toMatchObject({
      enabled: true,
      mode: 'managers',
      recipients: [],
      updatedBy: 'alice',
    });
    expect(company()['version']).toBe(4);
    expect(audits()).toEqual([
      expect.objectContaining({
        action: 'notifications.sms_company_updated',
        summary: 'Low-stock texts go to all managers',
        metadata: { enabled: true, mode: 'managers', recipients: 0, enabledBefore: false },
      }),
    ]);
    expect(
      await updateSmsAlertSettings(
        alice,
        { enabled: true, mode: 'managers', recipients: [], requestId: REQ },
        deps,
      ),
    ).toEqual({ changed: false });
    expect(company()['version']).toBe(4);
  });

  it('Chosen people: an employee and a manager, by name in the audit, uids only on the company', async () => {
    await updateSmsAlertSettings(
      alice,
      { enabled: true, mode: 'chosen', recipients: ['dee', 'carol'], requestId: REQ },
      deps,
    );
    expect(smsAlerts()).toMatchObject({ mode: 'chosen', recipients: ['dee', 'carol'] });
    expect(audits()[0]?.['summary']).toBe('Low-stock texts go to Dee and Carol');
    expect(JSON.stringify(smsAlerts())).not.toContain('Dee');
  });

  it('someone not an active member of this company: MEMBER_NOT_FOUND, nothing written', async () => {
    for (const uid of ['eve', 'nobody']) {
      await expect(
        updateSmsAlertSettings(
          alice,
          { enabled: true, mode: 'chosen', recipients: [uid], requestId: REQ },
          deps,
        ),
      ).rejects.toThrow('MEMBER_NOT_FOUND');
    }
    expect(smsAlerts()).toBeUndefined();
    expect(audits()).toEqual([]);
  });

  it('turning off never fails on the chosen people, even one removed meanwhile', async () => {
    await updateSmsAlertSettings(
      alice,
      { enabled: true, mode: 'chosen', recipients: ['dee'], requestId: REQ },
      deps,
    );
    member('dee', 'Dee', 'employee', 'removed');
    expect(
      await updateSmsAlertSettings(
        alice,
        { enabled: false, mode: 'chosen', recipients: ['dee'], requestId: REQ },
        deps,
      ),
    ).toEqual({ changed: true });
    expect(smsAlerts()).toMatchObject({ enabled: false });
  });

  it('turning on needs the switch and a plan with texts; the trial has none', async () => {
    const turnOn = () =>
      updateSmsAlertSettings(
        alice,
        { enabled: true, mode: 'managers', recipients: [], requestId: REQ },
        deps,
      );
    seed({ smsOn: false });
    await expect(turnOn()).rejects.toThrow('SMS_UNAVAILABLE');
    for (const planId of ['trial', 'starter']) {
      seed({ planId, status: planId === 'trial' ? 'trialing' : 'active' });
      (store.docs.get(`companies/${CID}/billing/subscription`) as Record<string, unknown>)[
        'trialEndsAt'
      ] = ts(NOW.getTime() + 86_400_000);
      await expect(turnOn(), planId).rejects.toThrow('SMS_NOT_ON_PLAN');
    }
    seed({ planId: 'premium' });
    expect(await turnOn()).toEqual({ changed: true });
  });

  it('read-only: turning off and taking someone off still work; turning on or adding is refused', async () => {
    await updateSmsAlertSettings(
      alice,
      { enabled: true, mode: 'chosen', recipients: ['dee', 'carol'], requestId: REQ },
      deps,
    );
    const sub = store.docs.get(`companies/${CID}/billing/subscription`) as Record<string, unknown>;
    sub['status'] = 'canceled';
    sub['currentPeriodEnd'] = ts(0);
    // Also off for the whole project: stopping texts never needs the switch.
    const config = store.docs.get('platformConfig/global') as Record<string, unknown>;
    config['featureFlags'] = { ...(config['featureFlags'] as object), smsAlerts: false };
    await expect(
      updateSmsAlertSettings(
        alice,
        { enabled: true, mode: 'chosen', recipients: ['dee', 'bob'], requestId: REQ },
        deps,
      ),
    ).rejects.toThrow(/ENTITLEMENT|READ_ONLY/);
    expect(
      await updateSmsAlertSettings(
        alice,
        { enabled: true, mode: 'chosen', recipients: ['dee'], requestId: REQ },
        deps,
      ),
    ).toEqual({ changed: true });
    expect(
      await updateSmsAlertSettings(
        alice,
        { enabled: false, mode: 'chosen', recipients: ['dee'], requestId: REQ },
        deps,
      ),
    ).toEqual({ changed: true });
    expect(smsAlerts()).toMatchObject({ enabled: false, recipients: ['dee'] });
    expect(audits().at(-1)?.['summary']).toBe('Turned off low-stock texts for the company');
  });
});
