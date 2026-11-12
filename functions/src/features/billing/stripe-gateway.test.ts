import type Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';

const logged = vi.hoisted(() => ({ errors: [] as Array<[string, Record<string, unknown>]> }));
vi.mock('firebase-functions/logger', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  error: (message: unknown, data: unknown) => {
    logged.errors.push([String(message), data as Record<string, unknown>]);
  },
}));

import * as functions from '../../index';
import { STRIPE_API_VERSION, validateStripeKey, validateWebhookSecret } from './stripe-config';
import {
  redactStripeMessage,
  stripeErrorFields,
  stripeGateway,
  subscriptionIdOf,
  subscriptionView,
} from './stripe-gateway';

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

  it('a discounted subscription (a promotion code) maps exactly like one without', () => {
    const base = {
      id: 'sub_1',
      customer: 'cus_1',
      status: 'trialing',
      currency: 'usd',
      cancel_at_period_end: false,
      cancel_at: null,
      canceled_at: null,
      ended_at: null,
      trial_end: 1_800_000_000,
      items: {
        data: [
          {
            price: { id: 'price_1', lookup_key: 'starter_monthly' },
            current_period_start: 1_700_000_000,
            current_period_end: 1_800_000_000,
          },
        ],
      },
    };
    const discounted = {
      ...base,
      discounts: [{ id: 'di_1', coupon: { id: 'LAUNCH20', percent_off: 20 } }],
    };
    const view = subscriptionView(discounted as unknown as Stripe.Subscription);
    expect(view).toEqual(subscriptionView(base as unknown as Stripe.Subscription));
    expect(view.items[0]?.lookupKey).toBe('starter_monthly');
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
    expect(form.get('allow_promotion_codes')).toBe('true');
    expect(form.has('discounts[0][coupon]')).toBe(false);
  });

  it('a promotion code box together with the 30-day trial: both are sent', async () => {
    const bodies: string[] = [];
    const fakeFetch = ((_url: string, init: RequestInit) => {
      bodies.push(init.body as string);
      return Promise.resolve(
        new Response(
          JSON.stringify({ id: 'cs_test_2', object: 'checkout.session', url: 'https://x' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    }) as unknown as typeof fetch;
    const gateway = stripeGateway(`sk_test_${'a'.repeat(24)}`, fakeFetch);
    await gateway.createCheckoutSession(
      {
        customerId: 'cus_1',
        priceId: 'price_1',
        currency: 'usd',
        companyId: 'a'.repeat(32),
        trialEndSeconds: 1_800_000_000,
        automaticTax: false,
        successUrl: 'https://staging.pilotbin.com/c/billing/?checkout=done',
        cancelUrl: 'https://staging.pilotbin.com/c/billing/?checkout=cancelled',
        expiresAtSeconds: 2_000_000_000,
      },
      'checkout-key-2',
    );
    const form = new URLSearchParams(bodies[0]);
    expect(form.get('allow_promotion_codes')).toBe('true');
    expect(form.get('subscription_data[trial_end]')).toBe('1800000000');
  });
});

describe('readable Stripe errors in the logs (D-178 follow-up, item 6)', () => {
  it('the whole message and the code, with keys, card-like numbers and emails masked', () => {
    const message =
      'Your account has Managed Payments turned on by default; you can disable it for this request by passing in managed_payments[enabled]=false. See https://docs.stripe.com/payments/managed-payments for details. Key sk_test_51AbCdEf****wxyz, customer jo@example.com, card 4242 4242 4242 4242.';
    const fields = stripeErrorFields('createCheckoutSession', {
      type: 'StripeInvalidRequestError',
      code: 'parameter_invalid',
      param: 'managed_payments',
      statusCode: 400,
      requestId: 'req_123',
      message,
    });
    expect(fields).toMatchObject({
      operation: 'createCheckoutSession',
      stripeType: 'StripeInvalidRequestError',
      stripeCode: 'parameter_invalid',
      stripeParam: 'managed_payments',
      stripeStatus: 400,
      stripeRequestId: 'req_123',
    });
    const logged = String(fields['stripeMessage']);
    expect(logged.length).toBeGreaterThan(200);
    expect(logged).toContain('managed_payments[enabled]=false');
    expect(logged).toContain('https://docs.stripe.com/payments/managed-payments');
    expect(logged).not.toMatch(/sk_test_|jo@example\.com|4242 4242/);
    expect(redactStripeMessage('whsec_abc123 and rk_live_zzz')).toBe('<secret> and <key>');
  });

  it('a failed call is logged that way, then thrown on unchanged', async () => {
    logged.errors.length = 0;
    const fakeFetch = (() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: {
              type: 'invalid_request_error',
              code: 'resource_missing',
              param: 'customer',
              message: 'No such customer: cus_404',
            },
          }),
          { status: 404, headers: { 'content-type': 'application/json', 'request-id': 'req_9' } },
        ),
      )) as unknown as typeof fetch;
    const gateway = stripeGateway(`sk_test_${'a'.repeat(24)}`, fakeFetch);
    await expect(gateway.customerCurrency('cus_404')).rejects.toThrow('No such customer: cus_404');
    expect(logged.errors).toEqual([
      [
        'stripe call failed',
        expect.objectContaining({
          operation: 'customerCurrency',
          stripeCode: 'resource_missing',
          stripeStatus: 404,
          stripeMessage: 'No such customer: cus_404',
        }),
      ],
    ]);
  });
});
