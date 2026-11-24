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
import type { OutgoingSms, SmsSendResult, SmsSender } from '../sms-sender';
import { updateNotificationSettings } from './settings';
import {
  confirmSmsVerification,
  getSmsStatus,
  removeSmsPhone,
  startSmsVerification,
} from './sms-settings';

/**
 * Texts, slice S1 (D-180 §12): the number, the code, consent, Premium only, behind the switch.
 * Twilio is always a fake here: nothing can send a real text.
 */
const CID: CompanyId = 'a'.repeat(32);
const NOW = new Date('2026-11-10T15:00:00Z');
const ts = (ms: number) => Timestamp.fromMillis(ms);
const alice = {
  companyId: CID,
  uid: 'alice',
  role: 'manager',
  capability: 'manage_settings',
  displayName: 'Alice',
} as unknown as CompanyContext;
const REQ = '10000000-0000-4000-8000-000000000001';
const PHONE = '+14165550123';
const FROM = '+18885550100';
const LINK_KEY = 'k'.repeat(40);

let sent: OutgoingSms[];
let answer: SmsSendResult;
let senderMissing: boolean;
const fakeSender: SmsSender = {
  send: (sms) => {
    sent.push(sms);
    return Promise.resolve(answer);
  },
};
const deps = (now = NOW) => ({
  clock: fixedClock(now),
  sender: () => Promise.resolve(senderMissing ? null : fakeSender),
  linkKey: () => LINK_KEY,
});
const SEED = JSON.parse(
  readFileSync(new URL('../../../../../scripts/seed/config.json', import.meta.url), 'utf8'),
) as Record<string, Record<string, unknown>>;

const phoneDoc = () => store.docs.get('users/alice/private/sms');
const settings = () => store.docs.get(`users/alice/notificationSettings/${CID}`);
const audits = () =>
  [...store.docs.entries()].filter(([p]) => p.includes('/auditLog/')).map(([, d]) => d);
const lastCode = () => /code is ([0-9]{6})/.exec(sent.at(-1)?.body ?? '')?.[1] ?? '';

function seed({ smsOn = true, planId = 'premium' } = {}) {
  store.docs.clear();
  const config = SEED['platformConfig/global'] as Record<string, unknown>;
  store.docs.set('platformConfig/global', {
    ...config,
    featureFlags: { ...(config['featureFlags'] as object), smsAlerts: smsOn },
    sms: { fromNumber: FROM },
    updatedAt: ts(0),
    updatedBy: 's',
  });
  for (const plan of ['premium', 'starter']) {
    store.docs.set(`plans/${plan}`, { ...SEED[`plans/${plan}`], updatedAt: ts(0), updatedBy: 's' });
  }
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
    planId,
    accessMode: 'full',
    accessModeUpdatedAt: ts(0),
    settings: { ...DEFAULT_COMPANY_SETTINGS, units: [{ label: 'each', precision: 0 }] },
    createdAt: ts(0),
    createdBy: 'alice',
    updatedAt: ts(0),
    version: 1,
  });
  store.docs.set(`companies/${CID}/billing/subscription`, {
    status: 'active',
    trialStartedAt: ts(0),
    trialEndsAt: ts(0),
    planId,
    currentPeriodEnd: ts(NOW.getTime() + 20 * 86_400_000),
    cancelAtPeriodEnd: false,
    provider: 'stripe',
    updatedAt: ts(0),
    version: 1,
  });
}

beforeEach(() => {
  seed();
  sent = [];
  answer = { kind: 'sent', messageId: `SM${'0'.repeat(32)}` };
  senderMissing = false;
});

async function verify() {
  await startSmsVerification(alice, { phone: '(416) 555-0123' }, deps());
  return confirmSmsVerification(
    alice,
    { code: lastCode(), consentVersion: 'sms-2026-11-10', requestId: REQ },
    deps(),
  );
}

describe('texts are off until switched on, and Premium only (S1)', () => {
  it('switched off: the status says so; every change is SMS_UNAVAILABLE and nothing is texted', async () => {
    seed({ smsOn: false });
    expect(await getSmsStatus(alice, deps())).toEqual({
      available: false,
      onPlan: true,
      phone: null,
      pendingPhone: null,
      optedOut: false,
      stockAlerts: 'off',
    });
    await expect(startSmsVerification(alice, { phone: PHONE }, deps())).rejects.toMatchObject({
      code: 'SMS_UNAVAILABLE',
    });
    await expect(
      confirmSmsVerification(
        alice,
        { code: '123456', consentVersion: 'sms-2026-11-10', requestId: REQ },
        deps(),
      ),
    ).rejects.toMatchObject({ code: 'SMS_UNAVAILABLE' });
    await expect(
      updateNotificationSettings(alice, { smsStockAlerts: 'on', requestId: REQ }, deps()),
    ).rejects.toMatchObject({ code: 'SMS_UNAVAILABLE' });
    expect(sent).toEqual([]);
    expect(phoneDoc()).toBeUndefined();
  });

  it('no sending number in the config is the same as off', async () => {
    const config = store.docs.get('platformConfig/global') as Record<string, unknown>;
    Reflect.deleteProperty(config, 'sms');
    expect((await getSmsStatus(alice, deps())).available).toBe(false);
  });

  it('a Starter company: SMS_NOT_ON_PLAN, nothing texted', async () => {
    seed({ planId: 'starter' });
    expect((await getSmsStatus(alice, deps())).onPlan).toBe(false);
    await expect(startSmsVerification(alice, { phone: PHONE }, deps())).rejects.toMatchObject({
      code: 'SMS_NOT_ON_PLAN',
    });
    expect(sent).toEqual([]);
  });

  it('the seed gives texts to Ultra and Premium only (D-202), never the trial', () => {
    for (const plan of ['ultra', 'premium']) {
      expect(SEED[`plans/${plan}`]?.['features'], plan).toEqual({ smsAlerts: true });
    }
    for (const plan of ['trial', 'starter']) {
      expect(SEED[`plans/${plan}`]?.['features'], plan).not.toHaveProperty('smsAlerts');
    }
  });
});

describe('adding a number: the code (S1)', () => {
  it('texts a 6-digit code from the sending number; stores only its hash, for 10 minutes', async () => {
    expect(await startSmsVerification(alice, { phone: '416 555-0123' }, deps())).toEqual({
      phone: PHONE,
      expiresAtMs: NOW.getTime() + 10 * 60_000,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: PHONE, from: FROM });
    const code = lastCode();
    expect(code).toMatch(/^[0-9]{6}$/);
    const stored = JSON.stringify(phoneDoc());
    expect(stored).not.toContain(code);
    expect(phoneDoc()).toMatchObject({ pending: { phone: PHONE, tries: 0 } });
    expect(phoneDoc()).not.toHaveProperty('phone');
    expect((await getSmsStatus(alice, deps())).pendingPhone).toBe(PHONE);
  });

  it('refuses a number that isn’t Canadian, before anything else', async () => {
    for (const phone of ['+44 20 7946 0958', '212 555 0123', '1-800-555-0123', 'call me']) {
      await expect(startSmsVerification(alice, { phone }, deps()), phone).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    }
    expect(sent).toEqual([]);
  });

  it('3 codes an hour per person: the 4th is RATE_LIMITED and not texted', async () => {
    for (let i = 0; i < 3; i += 1) await startSmsVerification(alice, { phone: PHONE }, deps());
    await expect(startSmsVerification(alice, { phone: PHONE }, deps())).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
    expect(sent).toHaveLength(3);
    // The per-number counter's key is a hash: no rate-limit document holds the number.
    const counters = [...store.docs.keys()].filter((p) => p.startsWith('rateLimits/'));
    expect(counters.some((p) => p.includes('smsVerificationsPerDayPerPhone:p:'))).toBe(true);
    expect(counters.join(' ')).not.toContain('4165550123');
  });

  it('a number that replied STOP gets no code', async () => {
    store.docs.set(`smsOptOuts/${PHONE}`, {
      status: 'opted_out',
      keyword: 'stop',
      changedAt: ts(0),
    });
    await expect(startSmsVerification(alice, { phone: PHONE }, deps())).rejects.toMatchObject({
      code: 'SMS_OPTED_OUT',
    });
    expect(sent).toEqual([]);
  });

  it('Twilio’s answers: no credentials, a STOP it knows of, a refusal', async () => {
    senderMissing = true;
    await expect(startSmsVerification(alice, { phone: PHONE }, deps())).rejects.toMatchObject({
      code: 'SMS_UNAVAILABLE',
    });
    senderMissing = false;
    answer = { kind: 'opted_out' };
    await expect(startSmsVerification(alice, { phone: PHONE }, deps())).rejects.toMatchObject({
      code: 'SMS_OPTED_OUT',
    });
    expect(store.docs.get(`smsOptOuts/${PHONE}`)).toMatchObject({
      status: 'opted_out',
      keyword: 'provider',
    });
    store.docs.delete(`smsOptOuts/${PHONE}`);
    answer = { kind: 'unknown' };
    await expect(startSmsVerification(alice, { phone: PHONE }, deps())).rejects.toMatchObject({
      code: 'SMS_SEND_FAILED',
    });
  });
});

describe('confirming: consent with its version and words (S1)', () => {
  it('the right code records the number, the consent and turns texts on for this company', async () => {
    expect(await verify()).toEqual({ phone: PHONE, stockAlerts: 'on' });
    const doc = phoneDoc() as Record<string, unknown>;
    expect(doc).toMatchObject({
      phone: PHONE,
      consent: {
        version: 'sms-2026-11-10',
        text: 'Text me Pilotbin low-stock alerts at +1 416 555 0123. Up to 10 texts a day. Message and data rates may apply. Reply STOP to stop, HELP for help.',
      },
    });
    expect((doc['consent'] as { at: Timestamp }).at.toMillis()).toBe(NOW.getTime());
    expect(doc).not.toHaveProperty('pending');
    expect(settings()).toMatchObject({
      email: { stockAlerts: 'immediate' },
      sms: { stockAlerts: 'on' },
    });
    expect(audits()).toHaveLength(1);
    expect(audits()[0]).toMatchObject({ action: 'notifications.sms_enabled' });
    // The number in any spelling, not just "555": the audit's createdAt seconds can hold that by
    // chance (1795550349 failed a CI run, 2026-11-24).
    expect(JSON.stringify(audits())).not.toMatch(/4165550123|416\D{0,2}555\D{0,2}0123/);
    expect(await getSmsStatus(alice, deps())).toMatchObject({
      phone: PHONE,
      pendingPhone: null,
      stockAlerts: 'on',
    });
  });

  it('a wrong code uses a try; the 5th wrong try ends the code; then even the right one fails', async () => {
    await startSmsVerification(alice, { phone: PHONE }, deps());
    const right = lastCode();
    const wrong = right === '000000' ? '111111' : '000000';
    const attempt = (code: string) =>
      confirmSmsVerification(
        alice,
        { code, consentVersion: 'sms-2026-11-10', requestId: REQ },
        deps(),
      );
    for (let i = 1; i <= 4; i += 1) {
      await expect(attempt(wrong)).rejects.toMatchObject({ code: 'SMS_CODE_INVALID' });
      expect(phoneDoc()).toMatchObject({ pending: { tries: i } });
    }
    await expect(attempt(wrong)).rejects.toMatchObject({ code: 'SMS_CODE_INVALID' });
    expect(phoneDoc()).not.toHaveProperty('pending');
    await expect(attempt(right)).rejects.toMatchObject({ code: 'SMS_CODE_INVALID' });
    expect(settings()).toBeUndefined();
  });

  it('a code after 10 minutes is refused', async () => {
    await startSmsVerification(alice, { phone: PHONE }, deps());
    await expect(
      confirmSmsVerification(
        alice,
        { code: lastCode(), consentVersion: 'sms-2026-11-10', requestId: REQ },
        deps(new Date(NOW.getTime() + 10 * 60_000 + 1)),
      ),
    ).rejects.toMatchObject({ code: 'SMS_CODE_INVALID' });
  });
});

describe('on, off, and removing the number (S1)', () => {
  it('texts on needs a verified number; off always works; the email choice is untouched', async () => {
    await expect(
      updateNotificationSettings(alice, { smsStockAlerts: 'on', requestId: REQ }, deps()),
    ).rejects.toMatchObject({ code: 'SMS_NO_PHONE' });
    await verify();
    expect(
      await updateNotificationSettings(alice, { smsStockAlerts: 'off', requestId: REQ }, deps()),
    ).toEqual({ stockAlerts: 'immediate', smsStockAlerts: 'off' });
    expect(settings()).toMatchObject({
      email: { stockAlerts: 'immediate' },
      sms: { stockAlerts: 'off' },
    });
    expect(
      await updateNotificationSettings(alice, { smsStockAlerts: 'on', requestId: REQ }, deps()),
    ).toEqual({ stockAlerts: 'immediate', smsStockAlerts: 'on' });
    // An email-only change answers as before (an older app's strict parse).
    expect(
      await updateNotificationSettings(alice, { stockAlerts: 'off', requestId: REQ }, deps()),
    ).toEqual({ stockAlerts: 'off' });
    expect(settings()).toMatchObject({ email: { stockAlerts: 'off' }, sms: { stockAlerts: 'on' } });
  });

  it('a number that replied STOP can’t be turned back on from Settings', async () => {
    await verify();
    await updateNotificationSettings(alice, { smsStockAlerts: 'off', requestId: REQ }, deps());
    store.docs.set(`smsOptOuts/${PHONE}`, {
      status: 'opted_out',
      keyword: 'stop',
      changedAt: ts(0),
    });
    expect((await getSmsStatus(alice, deps())).optedOut).toBe(true);
    await expect(
      updateNotificationSettings(alice, { smsStockAlerts: 'on', requestId: REQ }, deps()),
    ).rejects.toMatchObject({ code: 'SMS_OPTED_OUT' });
  });

  it('leaving Premium: texts can’t be turned on, and the number can still be removed', async () => {
    await verify();
    await updateNotificationSettings(alice, { smsStockAlerts: 'off', requestId: REQ }, deps());
    const sub = store.docs.get(`companies/${CID}/billing/subscription`) as Record<string, unknown>;
    sub['planId'] = 'starter';
    await expect(
      updateNotificationSettings(alice, { smsStockAlerts: 'on', requestId: REQ }, deps()),
    ).rejects.toMatchObject({ code: 'SMS_NOT_ON_PLAN' });
    expect(await removeSmsPhone(alice, { requestId: REQ }, deps())).toEqual({ removed: true });
  });

  it('remove: the number and consent go, texts off here; a second remove is a no-op', async () => {
    await verify();
    expect(await removeSmsPhone(alice, { requestId: REQ }, deps())).toEqual({ removed: true });
    expect(phoneDoc()).toBeUndefined();
    expect(settings()).toMatchObject({ sms: { stockAlerts: 'off' } });
    expect(audits().at(-1)).toMatchObject({ action: 'notifications.sms_removed' });
    expect(await removeSmsPhone(alice, { requestId: REQ }, deps())).toEqual({ removed: false });
  });
});

describe('an employee’s own texts (D-202): only while the company has chosen them', () => {
  const bob = {
    companyId: CID,
    uid: 'bob',
    role: 'employee',
    capability: 'view_own_notifications',
    displayName: 'Bob',
  } as unknown as CompanyContext;
  const bobSettings = () => store.docs.get(`users/bob/notificationSettings/${CID}`);
  function chooseBob(chosen: boolean) {
    store.docs.set(`companies/${CID}/members/bob`, {
      uid: 'bob',
      role: 'employee',
      status: 'active',
      displayName: 'Bob',
    });
    const company = store.docs.get(`companies/${CID}`) as Record<string, unknown>;
    company['settings'] = {
      ...(company['settings'] as object),
      smsAlerts: {
        enabled: true,
        mode: 'chosen',
        recipients: chosen ? ['bob'] : ['alice'],
        updatedAt: ts(0),
        updatedBy: 'alice',
      },
    };
  }

  it('not chosen: no code and no turning on (SMS_NOT_CHOSEN); the status and Off still work', async () => {
    chooseBob(false);
    await expect(startSmsVerification(bob, { phone: PHONE }, deps())).rejects.toThrow(
      'SMS_NOT_CHOSEN',
    );
    expect(sent).toEqual([]);
    expect(store.docs.get('users/bob/private/sms')).toBeUndefined();
    await expect(
      updateNotificationSettings(bob, { smsStockAlerts: 'on', requestId: REQ }, deps()),
    ).rejects.toThrow('SMS_NOT_CHOSEN');
    expect(await getSmsStatus(bob, deps())).toMatchObject({ phone: null, stockAlerts: 'off' });
    expect(await removeSmsPhone(bob, { requestId: REQ }, deps())).toEqual({ removed: false });
  });

  it('chosen: the code, the consent, texts on for this company', async () => {
    chooseBob(true);
    await startSmsVerification(bob, { phone: PHONE }, deps());
    expect(sent.map((t) => t.to)).toEqual([PHONE]);
    expect(
      await confirmSmsVerification(
        bob,
        { code: lastCode(), consentVersion: 'sms-2026-11-10', requestId: REQ },
        deps(),
      ),
    ).toEqual({ phone: PHONE, stockAlerts: 'on' });
    expect(bobSettings()).toMatchObject({ sms: { stockAlerts: 'on' } });
  });

  it('"No thanks" with nothing set yet is stored as Off (so the Home card goes) and audited', async () => {
    chooseBob(true);
    expect(
      await updateNotificationSettings(bob, { smsStockAlerts: 'off', requestId: REQ }, deps()),
    ).toEqual({ stockAlerts: 'immediate', smsStockAlerts: 'off' });
    expect(bobSettings()).toMatchObject({ sms: { stockAlerts: 'off' }, version: 1 });
    expect(audits().map((a) => a['summary'])).toEqual([
      'Turned off low-stock texts for themselves',
    ]);
    // A second time changes nothing.
    await updateNotificationSettings(bob, { smsStockAlerts: 'off', requestId: REQ }, deps());
    expect(bobSettings()).toMatchObject({ version: 1 });
  });

  it('the low-stock emails stay managers’: an employee can’t change them', async () => {
    chooseBob(true);
    await expect(
      updateNotificationSettings(bob, { stockAlerts: 'off', requestId: REQ }, deps()),
    ).rejects.toThrow('PERMISSION_DENIED');
    expect(bobSettings()).toBeUndefined();
  });
});
