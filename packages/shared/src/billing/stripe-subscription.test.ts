import { describe, expect, it } from 'vitest';

import {
  mapStripeSubscription,
  type StoredBilling,
  type StripeSubscriptionView,
} from './stripe-subscription';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 10, 12);
const START = NOW - 10 * DAY;
const END = NOW + 20 * DAY;

const view = (over: Partial<StripeSubscriptionView> = {}): StripeSubscriptionView => ({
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
      priceId: 'price_ultra_m',
      lookupKey: 'ultra_monthly',
      currentPeriodStartMs: START,
      currentPeriodEndMs: END,
    },
  ],
  ...over,
});
const trialing: StoredBilling = {
  status: 'trialing',
  graceEndsAtMs: null,
  lastPaymentFailureAtMs: null,
};

describe('mapStripeSubscription (D-178 §8.6)', () => {
  it('active: the plan, interval, currency and period; Stripe IDs kept', () => {
    expect(mapStripeSubscription(trialing, view(), NOW, 7)).toEqual({
      kind: 'apply',
      unexpected: false,
      fields: {
        status: 'active',
        planId: 'ultra',
        planInterval: 'month',
        currency: 'cad',
        currentPeriodStartMs: START,
        currentPeriodEndMs: END,
        cancelAtPeriodEnd: false,
        canceledAtMs: null,
        graceEndsAtMs: null,
        lastPaymentFailureAtMs: null,
        providerCustomerId: 'cus_1',
        providerSubscriptionId: 'sub_1',
        providerPriceId: 'price_ultra_m',
        providerStatus: 'active',
      },
    });
  });

  it('active after a failure clears the grace and the failure', () => {
    const result = mapStripeSubscription(
      { status: 'past_due', graceEndsAtMs: NOW + DAY, lastPaymentFailureAtMs: NOW - DAY },
      view(),
      NOW,
      7,
    );
    expect(result.kind === 'apply' && result.fields).toMatchObject({
      status: 'active',
      graceEndsAtMs: null,
      lastPaymentFailureAtMs: null,
    });
  });

  it('trialing (our trial carried into Stripe): active, paid through the trial’s end', () => {
    const result = mapStripeSubscription(
      trialing,
      view({ status: 'trialing', trialEndMs: NOW + 5 * DAY }),
      NOW,
      7,
    );
    expect(result.kind === 'apply' && result.fields).toMatchObject({
      status: 'active',
      currentPeriodEndMs: NOW + 5 * DAY,
      providerStatus: 'trialing',
    });
  });

  it('cancel at period end, by the flag or by cancel_at (flexible billing)', () => {
    for (const over of [{ cancelAtPeriodEnd: true }, { cancelAtMs: END }]) {
      const result = mapStripeSubscription(trialing, view(over), NOW, 7);
      expect(result.kind === 'apply' && result.fields.cancelAtPeriodEnd).toBe(true);
      expect(result.kind === 'apply' && result.fields.status).toBe('active');
    }
  });

  it('past_due: grace from the first failure seen, never pushed later by a retry', () => {
    const first = mapStripeSubscription(
      { status: 'active', graceEndsAtMs: null, lastPaymentFailureAtMs: null },
      view({ status: 'past_due' }),
      NOW,
      7,
    );
    expect(first.kind === 'apply' && first.fields).toMatchObject({
      status: 'past_due',
      lastPaymentFailureAtMs: NOW,
      graceEndsAtMs: NOW + 7 * DAY,
    });
    const retry = mapStripeSubscription(
      { status: 'past_due', graceEndsAtMs: NOW + 7 * DAY, lastPaymentFailureAtMs: NOW },
      view({ status: 'past_due' }),
      NOW + 3 * DAY,
      7,
    );
    expect(retry.kind === 'apply' && retry.fields).toMatchObject({
      graceEndsAtMs: NOW + 7 * DAY,
      lastPaymentFailureAtMs: NOW,
    });
  });

  it('canceled: over when it ended, so the resolver reads it as ended now', () => {
    const result = mapStripeSubscription(
      trialing,
      view({ status: 'canceled', canceledAtMs: NOW - DAY, endedAtMs: NOW - 1000 }),
      NOW,
      7,
    );
    expect(result).toMatchObject({
      kind: 'apply',
      unexpected: false,
      fields: {
        status: 'canceled',
        canceledAtMs: NOW - DAY,
        currentPeriodEndMs: NOW - 1000,
        cancelAtPeriodEnd: false,
      },
    });
  });

  it.each(['unpaid', 'paused', 'something_new'])(
    '%s: canceled (read-only), flagged unexpected',
    (status) => {
      const result = mapStripeSubscription(trialing, view({ status }), NOW, 7);
      expect(result).toMatchObject({
        kind: 'apply',
        unexpected: true,
        fields: { status: 'canceled', currentPeriodEndMs: NOW },
      });
    },
  );

  it.each(['incomplete', 'incomplete_expired'])('%s: nothing changes', (status) => {
    expect(mapStripeSubscription(trialing, view({ status }), NOW, 7)).toEqual({
      kind: 'ignore',
      reason: 'incomplete',
    });
  });

  it('a price that isn’t ours, or a currency we don’t sell in: an error, so Stripe retries', () => {
    const foreign = view({
      items: [
        { priceId: 'p', lookupKey: 'other', currentPeriodStartMs: START, currentPeriodEndMs: END },
      ],
    });
    expect(mapStripeSubscription(trialing, foreign, NOW, 7)).toEqual({
      kind: 'error',
      reason: 'unknown_price',
    });
    expect(mapStripeSubscription(trialing, view({ currency: 'eur' }), NOW, 7)).toEqual({
      kind: 'error',
      reason: 'unknown_currency',
    });
  });

  it('an ended subscription on a price that isn’t ours still ends, on the stored plan (2026-11-16)', () => {
    const paid: StoredBilling = {
      status: 'active',
      graceEndsAtMs: null,
      lastPaymentFailureAtMs: null,
      plan: { planId: 'premium', interval: 'year', currency: 'cad' },
    };
    const ended = (over: Partial<StripeSubscriptionView>) =>
      view({ status: 'canceled', canceledAtMs: NOW - DAY, endedAtMs: NOW - 1000, ...over });
    const oldPrice = [
      {
        priceId: 'price_old',
        lookupKey: null,
        currentPeriodStartMs: START,
        currentPeriodEndMs: END,
      },
    ];
    expect(mapStripeSubscription(paid, ended({ items: oldPrice }), NOW, 7)).toMatchObject({
      kind: 'apply',
      unexpected: false,
      fields: {
        status: 'canceled',
        planId: 'premium',
        planInterval: 'year',
        currency: 'cad',
        providerPriceId: 'price_old',
        currentPeriodEndMs: NOW - 1000,
      },
    });
    // A currency we don't sell in, ended: the stored currency.
    expect(
      mapStripeSubscription(paid, ended({ items: oldPrice, currency: 'eur' }), NOW, 7),
    ).toMatchObject({ kind: 'apply', fields: { status: 'canceled', currency: 'cad' } });
    // Unpaid is ended too.
    expect(
      mapStripeSubscription(paid, ended({ items: oldPrice, status: 'unpaid' }), NOW, 7),
    ).toMatchObject({ kind: 'apply', unexpected: true, fields: { status: 'canceled' } });
    // No paid plan stored: nothing to end.
    expect(mapStripeSubscription(trialing, ended({ items: oldPrice }), NOW, 7)).toEqual({
      kind: 'ignore',
      reason: 'ended_unknown_price',
    });
    // Still billing on a price that isn't ours: still an error, whatever is stored.
    expect(mapStripeSubscription(paid, view({ items: oldPrice }), NOW, 7)).toEqual({
      kind: 'error',
      reason: 'unknown_price',
    });
  });

  it('USD in upper case still reads as usd; the yearly price as a year', () => {
    const result = mapStripeSubscription(
      trialing,
      view({
        currency: 'USD',
        items: [
          {
            priceId: 'p',
            lookupKey: 'premium_yearly',
            currentPeriodStartMs: START,
            currentPeriodEndMs: END,
          },
        ],
      }),
      NOW,
      7,
    );
    expect(result.kind === 'apply' && result.fields).toMatchObject({
      currency: 'usd',
      planId: 'premium',
      planInterval: 'year',
    });
  });

  it('active with no period from Stripe: an error, not a guess', () => {
    const noPeriod = view({
      items: [
        {
          priceId: 'p',
          lookupKey: 'starter_monthly',
          currentPeriodStartMs: null,
          currentPeriodEndMs: null,
        },
      ],
    });
    expect(mapStripeSubscription(trialing, noPeriod, NOW, 7)).toEqual({
      kind: 'error',
      reason: 'no_period',
    });
  });
});

describe('the scheduled plan change (D-196)', () => {
  const fieldsOf = (over: Partial<StripeSubscriptionView>) => {
    const result = mapStripeSubscription(trialing, view(over), NOW, 7);
    if (result.kind !== 'apply') throw new Error(result.kind);
    return result.fields;
  };

  it('a downgrade at the period end: the new plan, interval and when', () => {
    expect(
      fieldsOf({ scheduledChange: { lookupKey: 'starter_yearly', atMs: END } }).scheduledChange,
    ).toEqual({ planId: 'starter', planInterval: 'year', atMs: END });
  });

  it('the same plan on another interval is a change; the same plan and interval is not', () => {
    expect(
      fieldsOf({ scheduledChange: { lookupKey: 'ultra_yearly', atMs: END } }).scheduledChange,
    ).toEqual({ planId: 'ultra', planInterval: 'year', atMs: END });
    expect(
      fieldsOf({ scheduledChange: { lookupKey: 'ultra_monthly', atMs: END } }).scheduledChange,
    ).toBeNull();
  });

  it('nothing scheduled, or a price that isn’t ours: null, so the stored one is removed', () => {
    expect(fieldsOf({ scheduledChange: null }).scheduledChange).toBeNull();
    expect(
      fieldsOf({ scheduledChange: { lookupKey: 'legacy_plan', atMs: END } }).scheduledChange,
    ).toBeNull();
    expect(
      fieldsOf({ scheduledChange: { lookupKey: null, atMs: END } }).scheduledChange,
    ).toBeNull();
  });

  it('the schedule unread this time: absent, so the stored one stays', () => {
    expect('scheduledChange' in fieldsOf({})).toBe(false);
  });

  it('an ended subscription has no change left', () => {
    expect(
      fieldsOf({
        status: 'canceled',
        endedAtMs: NOW - 1000,
        scheduledChange: { lookupKey: 'starter_monthly', atMs: END },
      }).scheduledChange,
    ).toBeNull();
  });
});
