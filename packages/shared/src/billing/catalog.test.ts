import { describe, expect, it } from 'vitest';

import {
  ALL_PRICE_LOOKUP_KEYS,
  isBillingCurrency,
  parsePriceLookupKey,
  priceLookupKey,
} from './catalog';

describe('the Stripe catalogue by lookup key (D-178)', () => {
  it('six prices: three plans, monthly and yearly', () => {
    expect(ALL_PRICE_LOOKUP_KEYS).toEqual([
      'starter_monthly',
      'starter_yearly',
      'ultra_monthly',
      'ultra_yearly',
      'premium_monthly',
      'premium_yearly',
    ]);
  });

  it('a key names its plan and interval, and back', () => {
    for (const key of ALL_PRICE_LOOKUP_KEYS) {
      const parsed = parsePriceLookupKey(key);
      expect(parsed).not.toBeNull();
      if (parsed !== null) expect(priceLookupKey(parsed.planId, parsed.interval)).toBe(key);
    }
    expect(parsePriceLookupKey('ultra_yearly')).toEqual({ planId: 'ultra', interval: 'year' });
  });

  it.each([
    null,
    undefined,
    '',
    'trial_monthly',
    'business_yearly',
    'ultra_weekly',
    'Ultra_monthly',
    'ultra_monthly_v2',
  ])('%s is not one of ours', (key) => {
    expect(parsePriceLookupKey(key)).toBeNull();
  });

  it('USD and CAD only', () => {
    expect(isBillingCurrency('usd')).toBe(true);
    expect(isBillingCurrency('cad')).toBe(true);
    expect(isBillingCurrency('CAD')).toBe(false);
    expect(isBillingCurrency('eur')).toBe(false);
  });
});

describe('Stripe IDs in our documents', () => {
  it('test-mode IDs (with underscores) are accepted; other prefixes are not', async () => {
    const { checkoutPendingSchema, stripeCustomerIdSchema } = await import('../schemas/billing');
    const at = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };
    expect(
      checkoutPendingSchema.safeParse({ sessionId: 'cs_test_a1B2c3', by: 'alice', expiresAt: at })
        .success,
    ).toBe(true);
    expect(stripeCustomerIdSchema.safeParse('cus_Q1w2E3r4').success).toBe(true);
    expect(stripeCustomerIdSchema.safeParse('sub_Q1w2E3r4').success).toBe(false);
    expect(stripeCustomerIdSchema.safeParse('cus_').success).toBe(false);
  });
});
