import { readFileSync } from 'node:fs';

import {
  DEFAULT_COMPANY_SETTINGS,
  eventDocSchema,
  fixedClock,
  subscriptionDocSchema,
  type StripeSubscriptionView,
} from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

/**
 * The webhook's event handling (D-178 §8.4) against the in-memory Firestore and a fake Stripe.
 * The emulator suite repeats the main sequence over real transactions (CI).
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

import type { BillingGateway, WebhookEventView } from '../stripe-gateway';
import { processStripeEvent } from './stripe-events';

/** The seeded config (scripts/seed/config.json): graceDays 7. */
const CONFIG = (
  JSON.parse(
    readFileSync(new URL('../../../../../scripts/seed/config.json', import.meta.url), 'utf8'),
  ) as Record<string, object>
)['platformConfig/global'];
const NOW = new Date('2026-11-10T12:00:00Z');
const DAY = 86_400_000;
const CID = 'a'.repeat(32);
const ts = (ms: number) => Timestamp.fromMillis(ms);
const SUB = `companies/${CID}/billing/subscription`;

function seed(sub: Record<string, unknown> = {}, company: Record<string, unknown> = {}) {
  store.docs.clear();
  store.committed.length = 0;
  store.docs.set('platformConfig/global', { ...CONFIG, updatedAt: ts(0), updatedBy: 'seed' });
  store.docs.set(`companies/${CID}`, {
    name: 'Harbor Print Co.',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts(NOW.getTime() - 10 * DAY),
    settings: { ...DEFAULT_COMPANY_SETTINGS, units: [{ label: 'each', precision: 0 }] },
    createdAt: ts(NOW.getTime() - 10 * DAY),
    createdBy: 'aliceUid01',
    updatedAt: ts(NOW.getTime() - 10 * DAY),
    version: 1,
    ...company,
  });
  store.docs.set(SUB, {
    status: 'trialing',
    trialStartedAt: ts(NOW.getTime() - 10 * DAY),
    trialEndsAt: ts(NOW.getTime() + 20 * DAY),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    providerCustomerId: 'cus_1',
    checkoutPending: {
      sessionId: 'cs_1',
      by: 'aliceUid01',
      expiresAt: ts(NOW.getTime() + 60_000),
    },
    updatedAt: ts(NOW.getTime() - 10 * DAY),
    version: 3,
    ...sub,
  });
  store.docs.set('stripeCustomers/cus_1', { companyId: CID, createdAt: ts(0) });
}

const stripeSub = (over: Partial<StripeSubscriptionView> = {}): StripeSubscriptionView => ({
  id: 'sub_1',
  customerId: 'cus_1',
  status: 'active',
  currency: 'cad',
  cancelAtPeriodEnd: false,
  cancelAtMs: null,
  canceledAtMs: null,
  endedAtMs: null,
  trialEndMs: null,
  items: [
    {
      priceId: 'price_u',
      lookupKey: 'ultra_monthly',
      currentPeriodStartMs: NOW.getTime(),
      currentPeriodEndMs: NOW.getTime() + 30 * DAY,
    },
  ],
  ...over,
});

let current: StripeSubscriptionView;
const retrieve = vi.fn((id: string) => Promise.resolve({ ...current, id }));
const gateway = { retrieveSubscription: retrieve } as unknown as BillingGateway;
const deps = () => ({ gateway, clock: fixedClock(NOW) });
const event = (over: Partial<WebhookEventView> = {}): WebhookEventView => ({
  id: 'evt_1',
  type: 'customer.subscription.updated',
  subscriptionId: 'sub_1',
  ...over,
});
const sub = () => store.docs.get(SUB) as Record<string, unknown>;
const audits = () => [...store.docs.keys()].filter((p) => p.includes('/auditLog/'));

beforeEach(() => {
  seed();
  current = stripeSub();
  retrieve.mockClear();
});

describe('processStripeEvent (D-178 §8.4)', () => {
  it('subscribing during the trial: active, paid through the carried trial, Stripe IDs, audited', async () => {
    current = stripeSub({ status: 'trialing', trialEndMs: NOW.getTime() + 20 * DAY });
    expect(await processStripeEvent(event({ type: 'checkout.session.completed' }), deps())).toEqual(
      {
        outcome: 'applied',
        companyId: CID,
      },
    );
    expect(sub()).toMatchObject({
      status: 'active',
      planId: 'ultra',
      planInterval: 'month',
      currency: 'cad',
      provider: 'stripe',
      providerCustomerId: 'cus_1',
      providerSubscriptionId: 'sub_1',
      providerPriceId: 'price_u',
      providerStatus: 'trialing',
      cancelAtPeriodEnd: false,
      lastProviderEventId: 'evt_1',
      version: 4,
    });
    expect((sub()['currentPeriodEnd'] as Timestamp).toMillis()).toBe(NOW.getTime() + 20 * DAY);
    expect(sub()['checkoutPending']).toBeUndefined();
    // Still trialing dates kept as history.
    expect((sub()['trialEndsAt'] as Timestamp).toMillis()).toBe(NOW.getTime() + 20 * DAY);
    const [audit] = audits();
    expect(store.docs.get(audit ?? '')).toMatchObject({
      action: 'billing.subscription_changed',
      actorType: 'system',
      actorName: 'Pilotbin',
      metadata: { from: 'trialing', to: 'active', planId: 'ultra', currency: 'cad' },
    });
    expect(store.docs.get('billingEvents/evt_1')).toMatchObject({
      type: 'checkout.session.completed',
      outcome: 'applied',
      companyId: CID,
      subscriptionId: 'sub_1',
    });
  });

  it('a trial-ended company that subscribes gets full access back (the hint too)', async () => {
    seed(
      { status: 'trial_expired', trialEndsAt: ts(NOW.getTime() - DAY) },
      { accessMode: 'read_only' },
    );
    await processStripeEvent(event(), deps());
    expect(sub()['status']).toBe('active');
    expect(store.docs.get(`companies/${CID}`)).toMatchObject({ accessMode: 'full' });
  });

  it('a failed payment: past_due with 7 days of grace, kept (not pushed) by the next retry', async () => {
    seed({ status: 'active', provider: 'stripe', providerSubscriptionId: 'sub_1' });
    current = stripeSub({ status: 'past_due' });
    await processStripeEvent(event({ id: 'evt_f1', type: 'invoice.payment_failed' }), deps());
    expect((sub()['graceEndsAt'] as Timestamp).toMillis()).toBe(NOW.getTime() + 7 * DAY);
    const later = { gateway, clock: fixedClock(new Date(NOW.getTime() + 3 * DAY)) };
    await processStripeEvent(event({ id: 'evt_f2', type: 'invoice.payment_failed' }), later);
    expect((sub()['graceEndsAt'] as Timestamp).toMillis()).toBe(NOW.getTime() + 7 * DAY);
    // Paid at last: grace and failure gone.
    current = stripeSub();
    await processStripeEvent(event({ id: 'evt_p', type: 'invoice.paid' }), later);
    expect(sub()['status']).toBe('active');
    expect(sub()['graceEndsAt']).toBeUndefined();
    expect(sub()['lastPaymentFailureAt']).toBeUndefined();
  });

  it('a failed payment writes one billing.payment_failed event per episode (slice 6)', async () => {
    seed({ status: 'active', provider: 'stripe', providerSubscriptionId: 'sub_1' });
    current = stripeSub({ status: 'past_due' });
    await processStripeEvent(event({ id: 'evt_f1', type: 'invoice.payment_failed' }), deps());
    const events = () =>
      [...store.docs.entries()].filter(([p]) => p.startsWith(`companies/${CID}/events/`));
    const id = `billing_payment_failed_${String(NOW.getTime())}`;
    expect(events().map(([p]) => p)).toEqual([`companies/${CID}/events/${id}`]);
    expect(store.docs.get(`companies/${CID}/events/${id}`)).toMatchObject({
      type: 'billing.payment_failed',
      dedupeKey: id,
      payload: { companyId: CID, failedAt: NOW.getTime(), graceEndsAt: NOW.getTime() + 7 * DAY },
      processing: 'pending',
    });
    expect(eventDocSchema.safeParse(store.docs.get(`companies/${CID}/events/${id}`)).success).toBe(
      true,
    );
    // The next retry fails too, in the same episode: no second event.
    const later = { gateway, clock: fixedClock(new Date(NOW.getTime() + 3 * DAY)) };
    await processStripeEvent(event({ id: 'evt_f2', type: 'invoice.payment_failed' }), later);
    expect(events()).toHaveLength(1);
    // Paid, then failing again later: a new episode, a second event.
    current = stripeSub();
    await processStripeEvent(event({ id: 'evt_p', type: 'invoice.paid' }), later);
    current = stripeSub({ status: 'past_due' });
    const muchLater = { gateway, clock: fixedClock(new Date(NOW.getTime() + 40 * DAY)) };
    await processStripeEvent(event({ id: 'evt_f3', type: 'invoice.payment_failed' }), muchLater);
    expect(events()).toHaveLength(2);
  });

  it('a renewal or plan change keeps Stripe’s currency, whatever the company’s time zone now (item 2)', async () => {
    seed(
      { status: 'active', provider: 'stripe', providerSubscriptionId: 'sub_1', currency: 'cad' },
      { timezone: 'America/New_York' },
    );
    current = stripeSub({ currency: 'cad' });
    await processStripeEvent(event({ id: 'evt_renew', type: 'invoice.paid' }), deps());
    expect(sub()).toMatchObject({ status: 'active', currency: 'cad' });
  });

  it('canceled: read-only now, data kept, the hint follows', async () => {
    seed({ status: 'active', provider: 'stripe', providerSubscriptionId: 'sub_1' });
    current = stripeSub({
      status: 'canceled',
      canceledAtMs: NOW.getTime() - 1000,
      endedAtMs: NOW.getTime() - 1000,
    });
    await processStripeEvent(event({ type: 'customer.subscription.deleted' }), deps());
    expect(sub()['status']).toBe('canceled');
    expect(store.docs.get(`companies/${CID}`)).toMatchObject({ accessMode: 'read_only' });
  });

  it('an operator’s suspension wins: Stripe’s state waits in suspendedFromStatus', async () => {
    seed(
      { status: 'suspended', suspendedFromStatus: 'trialing', suspendedAt: ts(0) },
      { accessMode: 'blocked' },
    );
    await processStripeEvent(event(), deps());
    expect(sub()).toMatchObject({
      status: 'suspended',
      suspendedFromStatus: 'active',
      planId: 'ultra',
    });
    expect(store.docs.get(`companies/${CID}`)).toMatchObject({ accessMode: 'blocked' });
  });

  it('a deleted company (tombstone) or one being deleted: nothing written but the record', async () => {
    store.docs.set(`deletedCompanies/${CID}`, { status: 'done' });
    const before = JSON.stringify(sub());
    expect((await processStripeEvent(event(), deps())).outcome).toBe('company_gone');
    expect(JSON.stringify(sub())).toBe(before);
    seed({}, { status: 'deletion_pending' });
    expect((await processStripeEvent(event({ id: 'evt_2' }), deps())).outcome).toBe('company_gone');
  });

  it('a malformed company document is an error (Stripe retries), not "gone"', async () => {
    seed({}, { name: '' });
    await expect(processStripeEvent(event(), deps())).rejects.toThrow();
    expect(store.docs.has('billingEvents/evt_1')).toBe(false);
  });

  it('a later fetch already written: this one is stale and changes nothing', async () => {
    seed({ providerSyncedAt: ts(NOW.getTime() + 1000) });
    const before = JSON.stringify(sub());
    expect((await processStripeEvent(event(), deps())).outcome).toBe('stale');
    expect(JSON.stringify(sub())).toBe(before);
    expect(store.docs.get('billingEvents/evt_1')).toMatchObject({ outcome: 'stale' });
  });

  it('a second live subscription for the same company: the first is kept, flagged', async () => {
    seed({ status: 'active', provider: 'stripe', providerSubscriptionId: 'sub_first' });
    current = stripeSub({ id: 'sub_second' });
    const result = await processStripeEvent(event({ subscriptionId: 'sub_second' }), deps());
    expect(result).toEqual({
      outcome: 'duplicate_subscription',
      companyId: CID,
      alert: 'duplicate_subscription',
    });
    expect(sub()['providerSubscriptionId']).toBe('sub_first');
  });

  it('an older subscription ending leaves the current one alone (2026-11-16)', async () => {
    seed({
      status: 'active',
      provider: 'stripe',
      providerSubscriptionId: 'sub_current',
      planId: 'ultra',
      planInterval: 'month',
      currency: 'cad',
      currentPeriodEnd: ts(NOW.getTime() + 30 * DAY),
    });
    const before = JSON.stringify(sub());
    current = stripeSub({ status: 'canceled', endedAtMs: NOW.getTime() - 1000 });
    const result = await processStripeEvent(
      event({ type: 'customer.subscription.deleted', subscriptionId: 'sub_old' }),
      deps(),
    );
    expect(result).toEqual({ outcome: 'old_subscription', companyId: CID });
    expect(JSON.stringify(sub())).toBe(before);
    expect(store.docs.get('billingEvents/evt_1')).toMatchObject({ outcome: 'old_subscription' });
    expect(store.docs.get(`companies/${CID}`)).toMatchObject({ accessMode: 'full' });
  });

  it('our subscription ends on a price that lost its lookup key: canceled, not an error', async () => {
    seed({
      status: 'active',
      provider: 'stripe',
      providerSubscriptionId: 'sub_1',
      planId: 'premium',
      planInterval: 'year',
      currency: 'cad',
      currentPeriodEnd: ts(NOW.getTime() + 30 * DAY),
    });
    current = stripeSub({
      status: 'canceled',
      canceledAtMs: NOW.getTime() - 1000,
      endedAtMs: NOW.getTime() - 1000,
      items: [
        { priceId: 'price_old', lookupKey: null, currentPeriodStartMs: 0, currentPeriodEndMs: 1 },
      ],
    });
    const result = await processStripeEvent(
      event({ type: 'customer.subscription.deleted' }),
      deps(),
    );
    expect(result.outcome).toBe('applied');
    expect(sub()).toMatchObject({ status: 'canceled', planId: 'premium', planInterval: 'year' });
    expect(store.docs.get(`companies/${CID}`)).toMatchObject({ accessMode: 'read_only' });
  });

  it('resubscribing after a cancellation replaces the old subscription', async () => {
    seed({ status: 'canceled', provider: 'stripe', providerSubscriptionId: 'sub_old' });
    current = stripeSub({ id: 'sub_new' });
    await processStripeEvent(event({ subscriptionId: 'sub_new' }), deps());
    expect(sub()).toMatchObject({ status: 'active', providerSubscriptionId: 'sub_new' });
  });

  it('the same event twice: handled once', async () => {
    await processStripeEvent(event(), deps());
    const writes = store.committed.length;
    expect(await processStripeEvent(event(), deps())).toEqual({ outcome: 'duplicate' });
    expect(store.committed.length).toBe(writes);
    expect(retrieve).toHaveBeenCalledTimes(1);
  });

  it('a delivery recorded meanwhile (by a parallel delivery) is not applied twice', async () => {
    retrieve.mockImplementationOnce((id: string) => {
      store.docs.set('billingEvents/evt_1', { outcome: 'applied' });
      return Promise.resolve({ ...current, id });
    });
    expect(await processStripeEvent(event(), deps())).toEqual({
      outcome: 'duplicate',
      companyId: CID,
    });
    expect(sub()['status']).toBe('trialing');
  });

  it('events we don’t handle, or without a subscription: answered and recorded as ignored', async () => {
    expect((await processStripeEvent(event({ type: 'charge.refunded' }), deps())).outcome).toBe(
      'ignored',
    );
    expect(
      (await processStripeEvent(event({ id: 'evt_x', subscriptionId: null }), deps())).outcome,
    ).toBe('ignored');
    expect(retrieve).not.toHaveBeenCalled();
    expect(sub()['status']).toBe('trialing');
  });

  it('a customer we never made: recorded, flagged, nothing written to any company', async () => {
    current = stripeSub({ customerId: 'cus_unknown' });
    expect(await processStripeEvent(event(), deps())).toEqual({
      outcome: 'unknown_customer',
      alert: 'unknown_customer',
    });
    expect(sub()['status']).toBe('trialing');
  });

  it('the first payment not through yet (incomplete): nothing changes', async () => {
    current = stripeSub({ status: 'incomplete' });
    expect((await processStripeEvent(event(), deps())).outcome).toBe('ignored');
    expect(sub()['provider']).toBe('none');
  });

  it('a price that isn’t ours: an error (Stripe retries), nothing recorded', async () => {
    current = stripeSub({
      items: [{ priceId: 'p', lookupKey: 'other', currentPeriodStartMs: 0, currentPeriodEndMs: 1 }],
    });
    await expect(processStripeEvent(event(), deps())).rejects.toThrow();
    expect(store.docs.has('billingEvents/evt_1')).toBe(false);
  });

  it('unpaid (our settings never produce it): read-only, flagged for the operator', async () => {
    current = stripeSub({ status: 'unpaid' });
    const result = await processStripeEvent(event(), deps());
    expect(result).toMatchObject({ outcome: 'applied', alert: 'unexpected_status' });
    expect(sub()['status']).toBe('canceled');
  });

  it('cancel at period end: still active, the flag set, audited', async () => {
    seed({
      status: 'active',
      provider: 'stripe',
      providerSubscriptionId: 'sub_1',
      planId: 'ultra',
      planInterval: 'month',
    });
    current = stripeSub({ cancelAtPeriodEnd: true });
    await processStripeEvent(event(), deps());
    expect(sub()).toMatchObject({ status: 'active', cancelAtPeriodEnd: true });
    expect(audits()).toHaveLength(1);
  });
});

describe('the scheduled plan change (D-196)', () => {
  const at = NOW.getTime() + 30 * DAY;
  const later = (n: number) => ({ gateway, clock: fixedClock(new Date(NOW.getTime() + n)) });

  it('written when the portal schedules a downgrade, removed when it’s undone', async () => {
    current = stripeSub({ scheduledChange: { lookupKey: 'starter_yearly', atMs: at } });
    await processStripeEvent(event({ id: 'evt_a' }), later(0));
    expect(sub()['scheduledChange']).toEqual({
      planId: 'starter',
      planInterval: 'year',
      at: ts(at),
    });
    expect(subscriptionDocSchema.safeParse(sub()).success).toBe(true);
    // The schedule couldn't be read this time: the notice stays.
    current = stripeSub();
    await processStripeEvent(event({ id: 'evt_b' }), later(1000));
    expect(sub()['scheduledChange']).toEqual({
      planId: 'starter',
      planInterval: 'year',
      at: ts(at),
    });
    // Released in the portal (or run): removed.
    current = stripeSub({ scheduledChange: null });
    await processStripeEvent(event({ id: 'evt_c' }), later(2000));
    expect(sub()).not.toHaveProperty('scheduledChange');
    expect(subscriptionDocSchema.safeParse(sub()).success).toBe(true);
  });

  it('a schedule changed again (only subscription_schedule.updated): the notice follows', async () => {
    current = stripeSub({ scheduledChange: { lookupKey: 'ultra_yearly', atMs: at } });
    await processStripeEvent(event({ id: 'evt_s1' }), later(0));
    current = stripeSub({ scheduledChange: { lookupKey: 'starter_yearly', atMs: at } });
    expect(
      await processStripeEvent(
        event({ id: 'evt_s2', type: 'subscription_schedule.updated' }),
        later(1000),
      ),
    ).toEqual({ outcome: 'applied', companyId: CID });
    expect(sub()['scheduledChange']).toEqual({
      planId: 'starter',
      planInterval: 'year',
      at: ts(at),
    });
    // Undone in the portal: the schedule is released.
    current = stripeSub({ scheduledChange: null });
    await processStripeEvent(
      event({ id: 'evt_s3', type: 'subscription_schedule.released' }),
      later(2000),
    );
    expect(sub()).not.toHaveProperty('scheduledChange');
  });

  it('the subscription ends: the notice goes with it', async () => {
    seed({
      status: 'active',
      provider: 'stripe',
      providerSubscriptionId: 'sub_1',
      scheduledChange: { planId: 'starter', planInterval: 'month', at: ts(at) },
    });
    current = stripeSub({
      status: 'canceled',
      canceledAtMs: NOW.getTime() - DAY,
      endedAtMs: NOW.getTime() - 1000,
    });
    await processStripeEvent(event({ type: 'customer.subscription.deleted' }), deps());
    expect(sub()).not.toHaveProperty('scheduledChange');
  });
});

describe('Premium covers up to 3 companies (D-200)', () => {
  const B = 'b'.repeat(32);
  const C = 'c'.repeat(32);
  const COVERED = (id: string) => `companies/${id}/billing/subscription`;
  const premiumNow = (over: Partial<StripeSubscriptionView> = {}) =>
    stripeSub({
      items: [
        {
          priceId: 'price_p',
          lookupKey: 'premium_yearly',
          currentPeriodStartMs: NOW.getTime(),
          currentPeriodEndMs: NOW.getTime() + 365 * DAY,
        },
      ],
      ...over,
    });
  const coveredCompany = (id: string, name: string) => {
    store.docs.set(`companies/${id}`, {
      ...(store.docs.get(`companies/${CID}`) as Record<string, unknown>),
      name,
      planId: 'premium',
      accessMode: 'full',
    });
    store.docs.set(COVERED(id), {
      status: 'active',
      trialStartedAt: ts(NOW.getTime() - DAY),
      trialEndsAt: ts(NOW.getTime() - DAY),
      planId: 'premium',
      planInterval: 'year',
      currency: 'cad',
      currentPeriodEnd: ts(NOW.getTime() + 200 * DAY),
      cancelAtPeriodEnd: false,
      provider: 'none',
      coveredBy: { companyId: CID, companyName: 'Harbor Print Co.' },
      updatedAt: ts(NOW.getTime() - DAY),
      version: 1,
    });
  };
  const seedSponsor = () => {
    seed({
      status: 'active',
      provider: 'stripe',
      providerSubscriptionId: 'sub_1',
      planId: 'premium',
      planInterval: 'year',
      currency: 'cad',
      currentPeriodEnd: ts(NOW.getTime() + 200 * DAY),
      covers: [
        { companyId: B, companyName: 'Old name' },
        { companyId: C, companyName: 'Harbor West' },
      ],
    });
    coveredCompany(B, 'Harbor North');
    coveredCompany(C, 'Harbor West');
  };
  const covered = (id: string) => store.docs.get(COVERED(id)) as Record<string, unknown>;
  const access = (id: string) =>
    (store.docs.get(`companies/${id}`) as Record<string, unknown>)['accessMode'];

  it('a renewal: each covered company copies the new period; the names are refreshed', async () => {
    seedSponsor();
    current = premiumNow();
    expect((await processStripeEvent(event(), deps())).outcome).toBe('applied');
    for (const id of [B, C]) {
      expect(covered(id)).toMatchObject({
        status: 'active',
        planId: 'premium',
        currentPeriodEnd: ts(NOW.getTime() + 365 * DAY),
        coveredBy: { companyId: CID, companyName: 'Harbor Print Co.' },
      });
      expect(subscriptionDocSchema.safeParse(covered(id)).success).toBe(true);
      expect(access(id)).toBe('full');
    }
    expect(sub()['covers']).toEqual([
      { companyId: B, companyName: 'Harbor North' },
      { companyId: C, companyName: 'Harbor West' },
    ]);
  });

  it('a failed payment: the grace period is copied, and the companies keep working', async () => {
    seedSponsor();
    current = premiumNow({ status: 'past_due' });
    await processStripeEvent(event(), deps());
    expect(covered(B)).toMatchObject({
      status: 'past_due',
      graceEndsAt: ts(NOW.getTime() + 7 * DAY),
    });
    expect(access(B)).toBe('full');
  });

  it.each([
    [
      'cancelled',
      { status: 'canceled', canceledAtMs: NOW.getTime() - 1000, endedAtMs: NOW.getTime() - 1000 },
    ],
    ['unpaid', { status: 'unpaid' }],
  ] as const)(
    'Premium %s: the covered companies are read-only, their data kept',
    async (_l, over) => {
      seedSponsor();
      current = premiumNow(over);
      await processStripeEvent(event({ type: 'customer.subscription.deleted' }), deps());
      for (const id of [B, C]) {
        expect(covered(id)['status']).toBe('canceled');
        expect(access(id)).toBe('read_only');
        expect(store.docs.has(`companies/${id}`)).toBe(true);
      }
      // Still listed, so Premium coming back restores them.
      expect((sub()['covers'] as unknown[]).length).toBe(2);
      expect(audits().some((p) => p.startsWith(`companies/${B}/auditLog/`))).toBe(true);
    },
  );

  it('a change to Ultra: covered companies read-only; Premium again: full access again', async () => {
    seedSponsor();
    current = stripeSub();
    await processStripeEvent(event(), deps());
    expect(covered(B)['status']).toBe('canceled');
    expect(access(B)).toBe('read_only');
    current = premiumNow();
    await processStripeEvent(event({ id: 'evt_2' }), {
      ...deps(),
      clock: fixedClock(new Date(NOW.getTime() + 1000)),
    });
    expect(covered(B)['status']).toBe('active');
    expect(access(B)).toBe('full');
  });

  it('a covered company deleted since drops from the list; nothing is written to it', async () => {
    seedSponsor();
    store.docs.delete(`companies/${C}`);
    current = premiumNow();
    await processStripeEvent(event(), deps());
    expect(sub()['covers']).toEqual([{ companyId: B, companyName: 'Harbor North' }]);
    expect(store.docs.get(COVERED(C))).toMatchObject({
      currentPeriodEnd: ts(NOW.getTime() + 200 * DAY),
    });
  });

  it('an operator suspension of a covered company wins: the copy waits in suspendedFromStatus', async () => {
    seedSponsor();
    store.docs.set(COVERED(B), {
      ...covered(B),
      status: 'suspended',
      suspendedFromStatus: 'active',
      suspendedAt: ts(0),
    });
    current = premiumNow({ status: 'canceled', endedAtMs: NOW.getTime() - 1000 });
    await processStripeEvent(event({ type: 'customer.subscription.deleted' }), deps());
    expect(covered(B)).toMatchObject({ status: 'suspended', suspendedFromStatus: 'canceled' });
  });

  it('a covered company that subscribes itself leaves its sponsor; the place is free again', async () => {
    seedSponsor();
    store.docs.set('stripeCustomers/cus_b', { companyId: B, createdAt: ts(0) });
    current = stripeSub({ id: 'sub_b', customerId: 'cus_b' });
    const result = await processStripeEvent(
      event({ id: 'evt_b', subscriptionId: 'sub_b' }),
      deps(),
    );
    expect(result).toEqual({ outcome: 'applied', companyId: B });
    expect(covered(B)).toMatchObject({ status: 'active', planId: 'ultra', provider: 'stripe' });
    expect(covered(B)).not.toHaveProperty('coveredBy');
    expect(subscriptionDocSchema.safeParse(covered(B)).success).toBe(true);
    expect(sub()['covers']).toEqual([{ companyId: C, companyName: 'Harbor West' }]);
  });
});
