import type Stripe from 'stripe';
import { describe, expect, it } from 'vitest';

import * as functions from '../../index';
import { STRIPE_API_VERSION, validateStripeKey, validateWebhookSecret } from './stripe-config';
import { stripeGateway, subscriptionIdOf, subscriptionView } from './stripe-gateway';

describe('the Stripe adapter (D-178)', () => {
  it('finds the subscription of a subscription, a Checkout session or an invoice', () => {
    expect(subscriptionIdOf({ object: 'subscription', id: 'sub_1' })).toBe('sub_1');
    expect(subscriptionIdOf({ object: 'checkout.session', subscription: 'sub_2' })).toBe('sub_2');
    expect(subscriptionIdOf({ object: 'checkout.session', subscription: { id: 'sub_3' } })).toBe(
      'sub_3',
    );
    expect(
      subscriptionIdOf({
        object: 'invoice',
        parent: { subscription_details: { subscription: 'sub_4' } },
      }),
    ).toBe('sub_4');
    expect(subscriptionIdOf({ object: 'invoice', parent: null })).toBeNull();
    expect(subscriptionIdOf({ object: 'checkout.session', subscription: null })).toBeNull();
    expect(subscriptionIdOf({ object: 'charge', id: 'ch_1' })).toBeNull();
    expect(subscriptionIdOf(null)).toBeNull();
  });

  it('a Stripe subscription becomes the view: seconds to ms, the period from its item', () => {
    const sub = {
      id: 'sub_1',
      customer: { id: 'cus_1' },
      status: 'active',
      currency: 'cad',
      cancel_at_period_end: false,
      cancel_at: null,
      canceled_at: null,
      ended_at: null,
      trial_end: 1_800_000_000,
      items: {
        data: [
          {
            price: { id: 'price_1', lookup_key: 'starter_yearly' },
            current_period_start: 1_700_000_000,
            current_period_end: 1_731_536_000,
          },
        ],
      },
    } as unknown as Stripe.Subscription;
    expect(subscriptionView(sub)).toEqual({
      id: 'sub_1',
      customerId: 'cus_1',
      status: 'active',
      currency: 'cad',
      cancelAtPeriodEnd: false,
      cancelAtMs: null,
      canceledAtMs: null,
      endedAtMs: null,
      trialEndMs: 1_800_000_000_000,
      items: [
        {
          priceId: 'price_1',
          lookupKey: 'starter_yearly',
          currentPeriodStartMs: 1_700_000_000_000,
          currentPeriodEndMs: 1_731_536_000_000,
        },
      ],
    });
  });

  it('test mode only: a live key is refused, and so is anything not a Stripe key', () => {
    expect(validateStripeKey('rk_test_abcdefghijklmnop')).toBe('rk_test_abcdefghijklmnop');
    expect(validateStripeKey('sk_test_abcdefghijklmnop')).toBe('sk_test_abcdefghijklmnop');
    expect(() => validateStripeKey('sk_live_abcdefghijklmnop')).toThrow();
    expect(() => validateStripeKey('rk_live_abcdefghijklmnop')).toThrow();
    expect(() => validateStripeKey(undefined)).toThrow();
    expect(() => validateStripeKey('pk_test_abcdefghijklmnop')).toThrow();
  });

  it('the placeholder signing secret counts as unset', () => {
    expect(validateWebhookSecret('whsec_placeholder')).toBeNull();
    expect(validateWebhookSecret(undefined)).toBeNull();
    expect(validateWebhookSecret('whsec_abcdefghijklmnopqrstuvwx')).toBe(
      'whsec_abcdefghijklmnopqrstuvwx',
    );
  });

  it('the API version is pinned to the one the SDK is typed for', () => {
    expect(STRIPE_API_VERSION).toBe('2026-09-30.endive');
  });

  it('stripeWebhook: public, in Toronto, bounded, with only the two Stripe secrets', () => {
    const endpoint = (
      functions.stripeWebhook as unknown as {
        __endpoint: {
          region?: string[];
          httpsTrigger?: { invoker?: string[] };
          maxInstances?: number;
          timeoutSeconds?: number;
          secretEnvironmentVariables?: Array<{ key: string }>;
        };
      }
    ).__endpoint;
    expect(endpoint.region).toEqual(['northamerica-northeast2']);
    expect(endpoint.httpsTrigger?.invoker).toEqual(['public']);
    expect(endpoint.maxInstances).toBe(10);
    expect(endpoint.timeoutSeconds).toBe(60);
    expect(endpoint.secretEnvironmentVariables?.map((s) => s.key).sort()).toEqual([
      'STRIPE_SECRET_KEY',
      'STRIPE_WEBHOOK_SECRET',
    ]);
  });
});

describe('the emulators never reach Stripe', () => {
  it('the placeholder secrets the emulator gets are refused', async () => {
    const { readFileSync } = await import('node:fs');
    const script = readFileSync(
      new URL('../../../../scripts/write-emulator-secrets.mjs', import.meta.url),
      'utf8',
    );
    const value = (name: string) => new RegExp(`${name}: '([^']*)'`).exec(script)?.[1];
    expect(() => validateStripeKey(value('STRIPE_SECRET_KEY'))).toThrow();
    expect(validateWebhookSecret(value('STRIPE_WEBHOOK_SECRET'))).toBeNull();
  });
});

describe('what Checkout sends to Stripe (D-178 follow-up, item 5)', () => {
  it('managed_payments[enabled]=false, explicitly, with Adaptive Pricing off', async () => {
    const bodies: string[] = [];
    const fakeFetch = ((url: string, init: RequestInit) => {
      expect(url).toBe('https://api.stripe.com/v1/checkout/sessions');
      bodies.push(init.body as string);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'cs_test_1',
            object: 'checkout.session',
            url: 'https://checkout.stripe.com/c/pay/cs_test_1',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    }) as unknown as typeof fetch;
    const gateway = stripeGateway(`sk_test_${'a'.repeat(24)}`, fakeFetch);
    await gateway.createCheckoutSession(
      {
        customerId: 'cus_1',
        priceId: 'price_1',
        currency: 'cad',
        companyId: 'a'.repeat(32),
        trialEndSeconds: null,
        automaticTax: false,
        successUrl: 'https://staging.pilotbin.com/c/billing/?checkout=done',
        cancelUrl: 'https://staging.pilotbin.com/c/billing/?checkout=cancelled',
        expiresAtSeconds: 2_000_000_000,
      },
      'checkout-key',
    );
    const form = new URLSearchParams(bodies[0]);
    expect(form.get('managed_payments[enabled]')).toBe('false');
    expect(form.get('adaptive_pricing[enabled]')).toBe('false');
    expect(form.get('currency')).toBe('cad');
  });
});
