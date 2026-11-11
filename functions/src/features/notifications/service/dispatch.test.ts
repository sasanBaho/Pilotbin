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
