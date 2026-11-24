import { readFileSync } from 'node:fs';

import { DEFAULT_COMPANY_SETTINGS, type CompanyId } from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

/**
 * The email dispatcher (D-180 §5) against the in-memory Firestore and a fake Resend. The two
 * collection-group queries are replaced by finders over the same store; the real queries and
 * their indexes run on the emulator (CI).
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

import * as functions from '../../../index';
import type { EmailSender, OutgoingEmail, SendResult } from '../email-sender';
import type { OutgoingSms, SmsSendResult, SmsSender } from '../sms-sender';
import { readUnsubscribeToken } from '../unsubscribe-token';
import { dispatchNotifications, type DispatchDeps } from './dispatch';

const CID: CompanyId = 'a'.repeat(32);
const ITEM = 'itemAAAAAAAAAAAAAAA1';
const KEY = 'k'.repeat(40);
const HOUR = 3_600_000;
let nowMs = Date.UTC(2026, 10, 10, 15);
const ts = (ms: number) => Timestamp.fromMillis(ms);
const SEED = JSON.parse(
  readFileSync(new URL('../../../../../scripts/seed/config.json', import.meta.url), 'utf8'),
) as Record<string, Record<string, unknown>>;

let sent: Array<{ email: OutgoingEmail; key: string }>;
let answer: SendResult;
const sender: EmailSender = {
  send: (email, key) => {
    sent.push({ email, key });
    return Promise.resolve(answer);
  },
};

// Twilio, always fake (D-180 §12): nothing here can send a real text.
let texts: OutgoingSms[] = [];
let smsAnswer: SmsSendResult = { kind: 'sent', messageId: `SM${'0'.repeat(32)}` };
let smsMissing = false;
const smsSender: SmsSender = {
  send: (sms) => {
    texts.push(sms);
    return Promise.resolve(smsAnswer);
  },
};

const docs = (prefix: string) =>
  [...store.docs.entries()].filter(([path]) => path.startsWith(prefix));
const deliveries = () => docs(`companies/${CID}/notificationDeliveries/`);

const deps = (): DispatchDeps => ({
  clock: { now: () => new Date(nowMs) },
  findPendingEvents: (sinceMs, limit) =>
    Promise.resolve(
      docs(`companies/${CID}/events/`)
        .filter(
          ([, d]) =>
            d['processing'] === 'pending' && (d['createdAt'] as Timestamp).toMillis() >= sinceMs,
        )
        .slice(0, limit)
        .map(([path]) => ({ companyId: CID, eventId: path.split('/').pop() ?? '' })),
    ),
  findDueDeliveries: (at, limit) =>
    Promise.resolve(
      deliveries()
        .filter(
          ([, d]) =>
            ['pending', 'retrying'].includes(String(d['status'])) &&
            (d['nextAttemptAt'] as Timestamp).toMillis() <= at,
        )
        .slice(0, limit)
        .map(([path]) => ({ companyId: CID, deliveryId: path.split('/').pop() ?? '' })),
    ),
  sender: () => sender,
  smsSender: () => Promise.resolve(smsMissing ? null : smsSender),
  linkKey: () => KEY,
  appOrigin: () => 'https://staging.pilotbin.com',
  onFailure: vi.fn(),
});

function member(uid: string, role: string, status = 'active', name = uid) {
  store.docs.set(`companies/${CID}/members/${uid}`, {
    uid,
    email: `${uid}@example.com`,
    displayName: name,
    role,
    status,
    joinedAt: ts(0),
    invitedBy: null,
  });
  store.docs.set(`users/${uid}`, {
    displayName: name,
    email: `${uid}@example.com`,
    emailVerified: true,
    companiesCreatedCount: 0,
    createdAt: ts(0),
    updatedAt: ts(0),
  });
}

function event(id: string, type: string, payload: Record<string, unknown>, atMs = nowMs) {
  store.docs.set(`companies/${CID}/events/${id}`, {
    type,
    dedupeKey: id.toLowerCase(),
    payload,
    createdAt: ts(atMs),
    processing: 'pending',
  });
}
const lowStock = (id = 'lowstock_1', quantity = 3) => {
  event(id, 'item.low_stock', {
    itemId: ITEM,
    itemName: 'Tiramisu',
    unit: 'box',
    quantity,
    minQuantity: 5,
  });
};

function seed(notifications: Record<string, unknown> | null = { enabled: true }) {
  store.docs.clear();
  store.committed.length = 0;
  nowMs = Date.UTC(2026, 10, 10, 15);
  sent = [];
  answer = { kind: 'sent', messageId: 'msg_1' };
  texts = [];
  smsAnswer = { kind: 'sent', messageId: `SM${'0'.repeat(32)}` };
  smsMissing = false;
  store.docs.set('platformConfig/global', {
    ...SEED['platformConfig/global'],
    ...(notifications === null ? {} : { notifications }),
    updatedAt: ts(0),
    updatedBy: 'seed',
  });
  store.docs.set(`companies/${CID}`, {
    name: 'Bakery Co',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts(0),
    settings: { ...DEFAULT_COMPANY_SETTINGS, units: [{ label: 'each', precision: 0 }] },
    createdAt: ts(0),
    createdBy: 'alice',
    updatedAt: ts(0),
    version: 1,
  });
  store.docs.set(`companies/${CID}/billing/subscription`, {
    status: 'trialing',
    trialStartedAt: ts(0),
    trialEndsAt: ts(nowMs + 10 * 24 * HOUR),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(0),
    version: 1,
  });
  member('alice', 'manager', 'active', 'Alice');
  member('carol', 'manager', 'active', 'Carol');
  member('bob', 'employee', 'active', 'Bob');
  member('eve', 'manager', 'removed', 'Eve');
}

beforeEach(() => {
  seed();
});

describe('dispatchNotifications (D-180 §5)', () => {
  it('a low-stock event: one email to each active manager, built from the event, marked sent', async () => {
    lowStock();
    const result = await dispatchNotifications(deps());
    expect(result).toMatchObject({ enabled: true, events: 1, created: 2, sent: 2 });
    expect(sent.map((s) => s.email.to).sort()).toEqual(['alice@example.com', 'carol@example.com']);
    const [first] = sent;
    expect(first?.email.subject).toBe('Low stock: Tiramisu (3 box left) · Bakery Co');
    expect(first?.key).toMatch(/^email_(alice|carol)_item_itemAAAAAAAAAAAAAAA1_\d+$/);
    expect(first?.email.tags).toEqual([
      { name: 'delivery', value: first?.key },
      { name: 'company', value: CID },
    ]);
    const unsubscribe = /<https:\/\/staging\.pilotbin\.com\/u\/\?t=([^>]+)>/.exec(
      first?.email.headers['List-Unsubscribe'] ?? '',
    )?.[1];
    expect(readUnsubscribeToken(KEY, unsubscribe ?? '')?.companyId).toBe(CID);
    expect(store.docs.get(`companies/${CID}/events/lowstock_1`)).toMatchObject({
      processing: 'done',
    });
    for (const [, d] of deliveries()) {
      expect(d).toMatchObject({ status: 'sent', providerMessageId: 'msg_1', attempts: 1 });
      expect(JSON.stringify(d)).not.toContain('@');
    }
  });

  it('a report and the item going low within 12 hours: one email per manager, not two', async () => {
    lowStock();
    // A minute apart (the same 12-hour window).
    event(
      'request_created_1',
      'request.created',
      { itemId: ITEM, itemName: 'Tiramisu', requestedBy: 'bob' },
      nowMs - 60_000,
    );
    await dispatchNotifications(deps());
    expect(sent).toHaveLength(2);
    expect(deliveries()).toHaveLength(2);
  });

  it('a reported-low email names the reporter; the reporting manager gets none', async () => {
    event('request_created_1', 'request.created', {
      itemId: ITEM,
      itemName: 'Tiramisu',
      requestedBy: 'alice',
    });
    await dispatchNotifications(deps());
    expect(sent.map((s) => s.email.to)).toEqual(['carol@example.com']);
    expect(sent[0]?.email.subject).toBe('Alice reported Tiramisu low · Bakery Co');
  });

  it('out of stock is said so', async () => {
    lowStock('lowstock_1', 0);
    await dispatchNotifications(deps());
    expect(sent[0]?.email.subject).toBe('Out of stock: Tiramisu · Bakery Co');
  });

  describe('the Order link (D-182)', () => {
    const LINK = 'https://shop.example.com/tiramisu?size=2&pack=6';
    const item = (orderLink?: string) => {
      store.docs.set(`companies/${CID}/items/${ITEM}`, {
        name: 'Tiramisu',
        ...(orderLink === undefined ? {} : { orderLink }),
      });
    };
    const hrefs = (html: string | undefined) =>
      [...(html ?? '').matchAll(/href="([^"]*)"/g)].map((m) => (m[1] ?? '').replace(/&amp;/g, '&'));

    it('the item’s stored link, exactly, in both parts of every manager’s email', async () => {
      item(LINK);
      lowStock();
      await dispatchNotifications(deps());
      expect(sent).toHaveLength(2);
      for (const { email } of sent) {
        expect(hrefs(email.html)).toContain(LINK);
        expect(email.html).toContain('>Order from shop.example.com</a>');
        expect(email.text).toContain(`Order from shop.example.com: ${LINK}`);
      }
    });

    it('read when sent: a link changed after the event is the new one', async () => {
      item('https://old.example.com/');
      lowStock();
      item(LINK);
      await dispatchNotifications(deps());
      expect(hrefs(sent[0]?.email.html)).toContain(LINK);
      expect(sent[0]?.email.html).not.toContain('old.example.com');
    });

    it('no link, a deleted item, or a link that isn’t a stored https one: no Order button', async () => {
      for (const setUp of [
        () => {
          item();
        },
        () => {
          // The item is gone.
        },
        () => {
          store.docs.set(`companies/${CID}/items/${ITEM}`, {
            orderLink: 'http://shop.example.com/',
          });
        },
      ]) {
        seed();
        setUp();
        lowStock();
        await dispatchNotifications(deps());
        expect(sent).toHaveLength(2);
        for (const { email } of sent) {
          expect(email.html).not.toContain('Order from');
          expect(email.text).not.toContain('Order from');
        }
      }
    });
  });

  it('a second run sends nothing more', async () => {
    lowStock();
    await dispatchNotifications(deps());
    sent = [];
    expect(await dispatchNotifications(deps())).toMatchObject({ events: 0, sent: 0 });
    expect(sent).toEqual([]);
  });

  it('off unless platformConfig.notifications is enabled, and the caps are set', async () => {
    for (const config of [null, { enabled: false }]) {
      seed(config);
      lowStock();
      expect((await dispatchNotifications(deps())).enabled).toBe(false);
      expect(sent).toEqual([]);
      expect(store.docs.get(`companies/${CID}/events/lowstock_1`)).toMatchObject({
        processing: 'pending',
      });
    }
    seed();
    const config = store.docs.get('platformConfig/global') as {
      rateLimits: Record<string, number>;
    };
    const rest = { ...config.rateLimits };
    Reflect.deleteProperty(rest, 'alertEmailsPerDayGlobal');
    store.docs.set('platformConfig/global', { ...config, rateLimits: rest });
    lowStock();
    expect(await dispatchNotifications(deps())).toMatchObject({
      enabled: false,
      capsMissing: true,
    });
  });

  it('a manager who turned alerts off gets none; a deactivated company sends nothing', async () => {
    store.docs.set(`users/carol/notificationSettings/${CID}`, {
      email: { stockAlerts: 'off' },
      updatedAt: ts(0),
      version: 1,
    });
    lowStock();
    await dispatchNotifications(deps());
    expect(sent.map((s) => s.email.to)).toEqual(['alice@example.com']);
    seed();
    store.docs.set(`companies/${CID}`, {
      ...(store.docs.get(`companies/${CID}`) as object),
      status: 'deactivated',
      deactivation: { by: 'alice', at: ts(0) },
    });
    lowStock();
    expect(await dispatchNotifications(deps())).toMatchObject({ events: 1, created: 0, sent: 0 });
  });

  it('turned off after the delivery was made, or an unverified or bouncing address: suppressed', async () => {
    lowStock();
    store.docs.set(`users/alice`, {
      ...(store.docs.get('users/alice') as object),
      emailVerified: false,
    });
    store.docs.set(`users/carol`, {
      ...(store.docs.get('users/carol') as object),
      emailStatus: 'bounced',
    });
    const result = await dispatchNotifications(deps());
    expect(result).toMatchObject({ sent: 0, suppressed: 2 });
    expect(
      deliveries()
        .map(([, d]) => d['errorCode'])
        .sort(),
    ).toEqual(['email_bounced', 'no_verified_email']);
  });

  it('the dev allowlist: only listed addresses get email', async () => {
    seed({ enabled: true, emailAllowlist: ['alice@example.com'] });
    lowStock();
    await dispatchNotifications(deps());
    expect(sent.map((s) => s.email.to)).toEqual(['alice@example.com']);
  });

  it('a per-person daily cap: the rest of the day’s alerts are suppressed', async () => {
    const config = store.docs.get('platformConfig/global') as {
      rateLimits: Record<string, number>;
    };
    store.docs.set('platformConfig/global', {
      ...config,
      rateLimits: { ...config.rateLimits, alertEmailsPerDayPerUser: 1 },
    });
    lowStock();
    await dispatchNotifications(deps());
    // Another item the same day: a new delivery, but the person's cap is used up.
    event('lowstock_2', 'item.low_stock', {
      itemId: 'itemBBBBBBBBBBBBBBB2',
      itemName: 'Flour',
      unit: 'kg',
      quantity: 1,
      minQuantity: 2,
    });
    sent = [];
    const result = await dispatchNotifications(deps());
    expect(result).toMatchObject({ sent: 0, suppressed: 2 });
    expect(deliveries().filter(([, d]) => d['errorCode'] === 'cap_user')).toHaveLength(2);
  });

  it('Resend unavailable: retried with backoff, then failed after the 5th', async () => {
    answer = { kind: 'retry' };
    store.docs.delete('companies/' + CID + '/members/carol');
    lowStock();
    await dispatchNotifications(deps());
    const [path] = deliveries()[0] ?? [''];
    expect(store.docs.get(path)).toMatchObject({
      status: 'retrying',
      attempts: 1,
      errorCode: 'provider_unavailable',
    });
    expect((store.docs.get(path)?.['nextAttemptAt'] as Timestamp).toMillis()).toBe(nowMs + 60_000);
    for (const wait of [60_000, 300_000, 1_800_000, 7_200_000]) {
      nowMs += wait;
      await dispatchNotifications(deps());
    }
    expect(store.docs.get(path)).toMatchObject({ status: 'retrying', attempts: 5 });
    nowMs += 6 * HOUR;
    await dispatchNotifications(deps());
    // Past 12 hours old by now: dropped as too late rather than tried a 6th time.
    expect(store.docs.get(path)?.['status']).toBe('failed');
    expect(sent.every((s) => s.key === sent[0]?.key)).toBe(true);
  });

  it('a rejected address fails at once; our key refused stops the run and gives the claim back', async () => {
    answer = { kind: 'rejected' };
    lowStock();
    expect(await dispatchNotifications(deps())).toMatchObject({ failed: 2 });
    seed();
    answer = { kind: 'unauthorized' };
    lowStock();
    const result = await dispatchNotifications(deps());
    expect(result).toMatchObject({ unauthorized: true, sent: 0 });
    expect(sent).toHaveLength(1);
    for (const [, d] of deliveries()) expect(d).toMatchObject({ status: 'pending', attempts: 0 });
  });

  it('events older than a day are never sent', async () => {
    lowStock('lowstock_old');
    store.docs.set(`companies/${CID}/events/lowstock_old`, {
      ...(store.docs.get(`companies/${CID}/events/lowstock_old`) as object),
      createdAt: ts(nowMs - 25 * HOUR),
    });
    expect(await dispatchNotifications(deps())).toMatchObject({ events: 0, sent: 0 });
  });

  it('runs every 5 minutes, one at a time, no retries, with only its two secrets', () => {
    const endpoint = (
      functions.dispatchNotifications as unknown as {
        __endpoint: {
          scheduleTrigger?: { schedule?: string; retryConfig?: object };
          maxInstances?: number;
          secretEnvironmentVariables?: Array<{ key: string }>;
        };
      }
    ).__endpoint;
    expect(endpoint.scheduleTrigger?.schedule).toBe('*/5 * * * *');
    expect(endpoint.scheduleTrigger?.retryConfig).toMatchObject({ retryCount: 0 });
    expect(endpoint.maxInstances).toBe(1);
    expect(endpoint.secretEnvironmentVariables?.map((s) => s.key).sort()).toEqual([
      'NOTIFY_LINK_KEY',
      'RESEND_API_KEY',
    ]);
  });
});

describe('texts in the same pipeline (D-180 §12, slice S2; D-202)', () => {
  const PHONE = '+14165550123';
  const BOB_PHONE = '+14165550124';
  const FROM = '+18885550100';
  const TODAY = '2026-11-10';
  const textDeliveries = () => deliveries().filter(([p]) => p.includes('/sms_'));

  /** A valid item, read when the text is sent (D-202): its name and what's left now. */
  function stockItem(
    id = ITEM,
    name = 'Tiramisu',
    quantity = 3,
    over: Record<string, unknown> = {},
  ) {
    store.docs.set(`companies/${CID}/items/${id}`, {
      name,
      nameLower: name.toLowerCase(),
      categoryId: null,
      supplierId: null,
      locationId: null,
      custom: {},
      unit: 'box',
      precision: 0,
      quantity,
      minQuantity: 5,
      lowStock: quantity <= 5,
      status: 'active',
      procurement: { state: 'none' },
      createdAt: ts(0),
      createdBy: 'alice',
      createdByName: 'Alice',
      updatedAt: ts(0),
      updatedBy: 'alice',
      version: 1,
      ...over,
    });
  }
  function personTexts(uid: string, phone: string, choice: 'on' | 'off' = 'on') {
    store.docs.set(`users/${uid}/notificationSettings/${CID}`, {
      email: { stockAlerts: 'off' },
      sms: { stockAlerts: choice },
      updatedAt: ts(0),
      version: 1,
    });
    store.docs.set(`users/${uid}/private/sms`, {
      phone,
      verifiedAt: ts(0),
      consent: { version: 'sms-2026-11-10', text: 'Text me…', at: ts(0) },
      updatedAt: ts(0),
    });
  }
  /** The company's own switch (D-202). */
  function companyTexts(
    smsAlerts: { enabled: boolean; mode: 'managers' | 'chosen'; recipients: string[] } | null,
  ) {
    const company = store.docs.get(`companies/${CID}`) as Record<string, unknown>;
    const settings = { ...(company['settings'] as Record<string, unknown>) };
    if (smsAlerts === null) Reflect.deleteProperty(settings, 'smsAlerts');
    else settings['smsAlerts'] = { ...smsAlerts, updatedAt: ts(0), updatedBy: 'alice' };
    company['settings'] = settings;
  }
  /**
   * Texts on: the flag, a sending number, Premium, the company's texts on for all managers, and
   * Alice with a number and texts on (emails off), and the item.
   */
  function textsOn(rateLimits: Record<string, number> = {}, planId = 'premium') {
    const config = store.docs.get('platformConfig/global') as Record<string, unknown>;
    store.docs.set('platformConfig/global', {
      ...config,
      featureFlags: { ...(config['featureFlags'] as object), smsAlerts: true },
      sms: { fromNumber: FROM },
      rateLimits: { ...(config['rateLimits'] as object), ...rateLimits },
    });
    for (const plan of ['trial', 'ultra', 'premium']) {
      store.docs.set(`plans/${plan}`, {
        ...SEED[`plans/${plan}`],
        updatedAt: ts(0),
        updatedBy: 's',
      });
    }
    store.docs.set(`companies/${CID}/billing/subscription`, {
      status: 'active',
      trialStartedAt: ts(0),
      trialEndsAt: ts(0),
      planId,
      currentPeriodEnd: ts(nowMs + 20 * 24 * HOUR),
      cancelAtPeriodEnd: false,
      provider: 'stripe',
      updatedAt: ts(0),
      version: 1,
    });
    companyTexts({ enabled: true, mode: 'managers', recipients: [] });
    personTexts('alice', PHONE);
    stockItem();
  }
  /** A text already made (fan-out done), so the send-time checks can be seen on their own. */
  function madeText(uid: string) {
    lowStock();
    (store.docs.get(`companies/${CID}/events/lowstock_1`) as Record<string, unknown>)[
      'processing'
    ] = 'done';
    store.docs.set(`companies/${CID}/notificationDeliveries/sms_${uid}_item_${ITEM}_${TODAY}`, {
      eventId: 'lowstock_1',
      recipientUid: uid,
      channel: 'sms',
      status: 'pending',
      attempts: 0,
      nextAttemptAt: ts(nowMs),
      createdAt: ts(nowMs),
      expiresAt: ts(nowMs + 30 * 24 * HOUR),
    });
  }

  it('switched off for the project (the seed): emails only, no text delivery is even made', async () => {
    lowStock();
    store.docs.set(`users/alice/notificationSettings/${CID}`, {
      email: { stockAlerts: 'immediate' },
      sms: { stockAlerts: 'on' },
      updatedAt: ts(0),
      version: 1,
    });
    expect(await dispatchNotifications(deps())).toMatchObject({ sms: false, sent: 2 });
    expect(textDeliveries()).toEqual([]);
    expect(texts).toEqual([]);
  });

  it('the company’s texts off, or never turned on: no text, whatever Alice chose', async () => {
    for (const setting of [null, { enabled: false, mode: 'managers' as const, recipients: [] }]) {
      seed();
      textsOn();
      companyTexts(setting);
      lowStock();
      expect(await dispatchNotifications(deps())).toMatchObject({ sms: true, sent: 1 });
      expect(textDeliveries()).toEqual([]);
      expect(texts).toEqual([]);
    }
  });

  it('All managers: Alice gets a text naming the item and what’s left, no link', async () => {
    textsOn();
    lowStock();
    expect(await dispatchNotifications(deps())).toMatchObject({ sms: true, sent: 2 });
    expect(sent.map((s) => s.email.to)).toEqual(['carol@example.com']);
    expect(texts).toEqual([
      {
        to: PHONE,
        from: FROM,
        body: 'Pilotbin: Tiramisu is low at Bakery Co (3 box left). Reply STOP to stop.',
      },
    ]);
    expect(texts[0]?.body).not.toMatch(/https?:/);
    const [[path, delivery]] = textDeliveries() as [[string, Record<string, unknown>]];
    expect(path).toMatch(new RegExp(`/sms_alice_item_${ITEM}_${TODAY}$`));
    expect(delivery).toMatchObject({ channel: 'sms', status: 'sent' });
    // The number itself, not just "555", which a timestamp in the record can hold by chance.
    expect(JSON.stringify(delivery)).not.toMatch(/416\D{0,2}555\D{0,2}012/);
    expect(JSON.stringify(delivery)).not.toContain('Tiramisu');
  });

  it('what’s left when the text is sent, out of stock said so, a report never names who', async () => {
    textsOn();
    lowStock('lowstock_1', 3);
    stockItem(ITEM, 'Tiramisu', 0);
    await dispatchNotifications(deps());
    expect(texts[0]?.body).toBe(
      'Pilotbin: Tiramisu is out of stock at Bakery Co. Reply STOP to stop.',
    );

    seed();
    textsOn();
    event('created_1', 'request.created', {
      itemId: ITEM,
      itemName: 'Tiramisu',
      requestedBy: 'bob',
    });
    await dispatchNotifications(deps());
    expect(texts[0]?.body).toBe(
      'Pilotbin: Tiramisu was reported low at Bakery Co (3 box left). Reply STOP to stop.',
    );
    expect(texts[0]?.body).not.toContain('Bob');
  });

  it('Chosen people: only them, an employee too; other managers get emails, never texts', async () => {
    textsOn();
    member('bob', 'employee', 'active', 'Bob');
    personTexts('bob', BOB_PHONE);
    companyTexts({ enabled: true, mode: 'chosen', recipients: ['bob'] });
    lowStock();
    await dispatchNotifications(deps());
    expect(texts.map((t) => t.to)).toEqual([BOB_PHONE]);
    expect(sent.map((s) => s.email.to)).toEqual(['carol@example.com']);
    expect(textDeliveries().map(([p]) => p.split('/').pop())).toEqual([
      `sms_bob_item_${ITEM}_${TODAY}`,
    ]);
  });

  it('Chosen people who turned texts off or never set them up: nobody is texted', async () => {
    textsOn();
    personTexts('bob', BOB_PHONE, 'off');
    companyTexts({ enabled: true, mode: 'chosen', recipients: ['bob', 'carol'] });
    lowStock();
    await dispatchNotifications(deps());
    expect(textDeliveries()).toEqual([]);
    expect(texts).toEqual([]);
  });

  it('Ultra has texts too; the trial has none', async () => {
    textsOn({}, 'ultra');
    lowStock();
    await dispatchNotifications(deps());
    expect(texts).toHaveLength(1);

    seed();
    textsOn({}, 'trial');
    lowStock();
    await dispatchNotifications(deps());
    expect(textDeliveries()[0]?.[1]).toMatchObject({
      status: 'suppressed',
      errorCode: 'not_on_plan',
    });
    expect(texts).toEqual([]);
  });

  it('one text per item per day in the company’s zone: later the same day, none; the next day, one', async () => {
    textsOn();
    lowStock('lowstock_1');
    await dispatchNotifications(deps());
    // 13 hours later is still 10 November in Toronto (23:00): an email again, no text.
    nowMs += 13 * HOUR;
    lowStock('lowstock_2', 2);
    await dispatchNotifications(deps());
    expect(texts).toHaveLength(1);
    expect(sent).toHaveLength(2);
    // Two hours later it's 11 November there.
    nowMs += 2 * HOUR;
    lowStock('lowstock_3', 1);
    stockItem(ITEM, 'Tiramisu', 1);
    await dispatchNotifications(deps());
    expect(texts).toHaveLength(2);
    expect(texts[1]?.body).toContain('(1 box left)');
  });

  it('checked again at send: the company turned texts off, someone not chosen any more, the item archived', async () => {
    textsOn();
    madeText('alice');
    companyTexts({ enabled: false, mode: 'managers', recipients: [] });
    await dispatchNotifications(deps());
    expect(textDeliveries()[0]?.[1]).toMatchObject({
      status: 'suppressed',
      errorCode: 'sms_company_off',
    });

    seed();
    textsOn();
    madeText('alice');
    companyTexts({ enabled: true, mode: 'chosen', recipients: ['carol'] });
    await dispatchNotifications(deps());
    expect(textDeliveries()[0]?.[1]).toMatchObject({
      status: 'suppressed',
      errorCode: 'not_recipient',
    });

    seed();
    textsOn();
    madeText('alice');
    stockItem(ITEM, 'Tiramisu', 3, { status: 'archived' });
    await dispatchNotifications(deps());
    expect(textDeliveries()[0]?.[1]).toMatchObject({ status: 'failed', errorCode: 'item_gone' });

    seed();
    textsOn();
    madeText('alice');
    store.docs.delete(`companies/${CID}/items/${ITEM}`);
    await dispatchNotifications(deps());
    expect(textDeliveries()[0]?.[1]).toMatchObject({ status: 'failed', errorCode: 'item_gone' });
    expect(texts).toEqual([]);
  });

  it('each reason not to text, as a suppressed delivery: STOP, number removed', async () => {
    textsOn();
    store.docs.set(`smsOptOuts/${PHONE}`, {
      status: 'opted_out',
      keyword: 'stop',
      changedAt: ts(0),
    });
    lowStock('lowstock_1');
    await dispatchNotifications(deps());
    expect(textDeliveries()[0]?.[1]).toMatchObject({
      status: 'suppressed',
      errorCode: 'sms_opted_out',
    });

    seed();
    textsOn();
    store.docs.delete('users/alice/private/sms');
    lowStock('lowstock_1');
    await dispatchNotifications(deps());
    expect(textDeliveries()[0]?.[1]).toMatchObject({ status: 'suppressed', errorCode: 'no_phone' });
    expect(texts).toEqual([]);
  });

  it('Twilio says the number opted out (21610): recorded, and never texted again', async () => {
    textsOn();
    smsAnswer = { kind: 'opted_out' };
    lowStock();
    await dispatchNotifications(deps());
    expect(store.docs.get(`smsOptOuts/${PHONE}`)).toMatchObject({
      status: 'opted_out',
      keyword: 'provider',
    });
    expect(textDeliveries()[0]?.[1]).toMatchObject({
      status: 'suppressed',
      errorCode: 'sms_opted_out',
    });
  });

  it('a timeout is never retried: a lost text beats a doubled one', async () => {
    textsOn();
    smsAnswer = { kind: 'unknown' };
    lowStock();
    await dispatchNotifications(deps());
    expect(textDeliveries()[0]?.[1]).toMatchObject({
      status: 'failed',
      errorCode: 'provider_unknown',
    });
    nowMs += HOUR;
    await dispatchNotifications(deps());
    expect(texts).toHaveLength(1);
  });

  it('the caps: 1 a day for Alice, so a second item’s text is suppressed', async () => {
    textsOn({ smsAlertsPerDayPerUser: 1 });
    stockItem('itemBBBBBBBBBBBBBBB2', 'Gelato', 1);
    lowStock('lowstock_1');
    event('lowstock_2', 'item.low_stock', {
      itemId: 'itemBBBBBBBBBBBBBBB2',
      itemName: 'Gelato',
      unit: 'tub',
      quantity: 1,
      minQuantity: 4,
    });
    await dispatchNotifications(deps());
    expect(texts).toHaveLength(1);
    expect(
      textDeliveries()
        .map(([, d]) => d['errorCode'] ?? d['status'])
        .sort(),
    ).toEqual(['cap_sms_user', 'sent']);
  });

  it('a cap missing from the config: texts are off for the run', async () => {
    textsOn();
    const config = store.docs.get('platformConfig/global') as Record<string, unknown>;
    const limits = { ...(config['rateLimits'] as Record<string, unknown>) };
    Reflect.deleteProperty(limits, 'smsAlertsPerDayGlobal');
    config['rateLimits'] = limits;
    lowStock();
    expect(await dispatchNotifications(deps())).toMatchObject({ sms: false });
    expect(textDeliveries()).toEqual([]);
  });

  it('no Twilio credentials: texts suppressed, emails still go', async () => {
    textsOn();
    smsMissing = true;
    lowStock();
    expect(await dispatchNotifications(deps())).toMatchObject({ sent: 1 });
    expect(textDeliveries()[0]?.[1]).toMatchObject({
      status: 'suppressed',
      errorCode: 'sms_unavailable',
    });
  });

  it('Twilio refuses our credentials: texts stop for the run, the claim is given back, emails go', async () => {
    textsOn();
    smsAnswer = { kind: 'unauthorized' };
    lowStock();
    const result = await dispatchNotifications(deps());
    expect(result).toMatchObject({ smsUnauthorized: true, sent: 1 });
    expect(textDeliveries()[0]?.[1]).toMatchObject({ status: 'pending', attempts: 0 });
  });
});
