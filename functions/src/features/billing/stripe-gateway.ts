import type { StripeSubscriptionView } from '@pilotbin/shared';
import Stripe from 'stripe';

import { STRIPE_API_VERSION } from './stripe-config';

/**
 * The only door to Stripe (D-178): the billing code talks to this narrow port, and tests use a
 * fake. Nothing of Stripe's own objects travels further than this file.
 */
export interface PriceView {
  id: string;
  lookupKey: string | null;
  active: boolean;
  interval: 'month' | 'year' | null;
  /** Minor units per currency: the default currency's and every currency option's. */
  amounts: Partial<Record<string, number>>;
}

export interface CheckoutRequest {
  customerId: string;
  priceId: string;
  currency: 'usd' | 'cad';
  companyId: string;
  trialEndSeconds: number | null;
  automaticTax: boolean;
  successUrl: string;
  cancelUrl: string;
  expiresAtSeconds: number;
}

/** What the webhook needs from an event: which subscription it is about, if any. */
export interface WebhookEventView {
  id: string;
  type: string;
  subscriptionId: string | null;
}

export interface BillingGateway {
  createCustomer(
    input: { companyId: string; name: string; email: string | null },
    idempotencyKey: string,
  ): Promise<{ id: string }>;
  deleteCustomer(id: string): Promise<void>;
  /**
   * The customer's currency once Stripe has fixed it (after its first subscription), else null.
   * Automatic currency never overrides it (D-178 follow-up, item 2).
   */
  customerCurrency(id: string): Promise<'usd' | 'cad' | null>;
  pricesByLookupKey(keys: readonly string[]): Promise<PriceView[]>;
  createCheckoutSession(
    request: CheckoutRequest,
    idempotencyKey: string,
  ): Promise<{ id: string; url: string | null }>;
  createPortalSession(customerId: string, returnUrl: string): Promise<{ url: string }>;
  retrieveSubscription(id: string): Promise<StripeSubscriptionView>;
  /** Verifies the signature on the raw bytes and returns the event; throws when it doesn't hold. */
  verifyEvent(rawBody: Buffer, signature: string, secret: string): WebhookEventView;
}

const ms = (seconds: number | null | undefined) =>
  seconds === null || seconds === undefined ? null : seconds * 1000;

const idOf = (value: string | { id: string } | null | undefined): string | null =>
  value === null || value === undefined ? null : typeof value === 'string' ? value : value.id;

/** The subscription an event concerns: the object itself, a Checkout session's, or an invoice's. */
export function subscriptionIdOf(object: unknown): string | null {
  if (typeof object !== 'object' || object === null) return null;
  const record = object as Record<string, unknown>;
  switch (record['object']) {
    case 'subscription':
      return typeof record['id'] === 'string' ? record['id'] : null;
    case 'checkout.session':
      return idOf(record['subscription'] as string | { id: string } | null);
    case 'invoice': {
      const parent = record['parent'] as
        | { subscription_details?: { subscription?: string | { id: string } } | null }
        | null
        | undefined;
      return idOf(parent?.subscription_details?.subscription ?? null);
    }
    default:
      return null;
  }
}

/** Maps Stripe's subscription to the view the shared mapping reads. */
export function subscriptionView(sub: Stripe.Subscription): StripeSubscriptionView {
  return {
    id: sub.id,
    customerId: idOf(sub.customer) ?? '',
    status: sub.status,
    currency: sub.currency,
    cancelAtPeriodEnd: sub.cancel_at_period_end,
    cancelAtMs: ms(sub.cancel_at),
    canceledAtMs: ms(sub.canceled_at),
    endedAtMs: ms(sub.ended_at),
    trialEndMs: ms(sub.trial_end),
    items: sub.items.data.map((item) => ({
      priceId: item.price.id,
      lookupKey: item.price.lookup_key,
      currentPeriodStartMs: ms(item.current_period_start),
      currentPeriodEndMs: ms(item.current_period_end),
    })),
  };
}

/**
 * `fetchImpl` is for tests only: Stripe's own fetch client over a fake, so a test can see exactly
 * what the SDK would send.
 */
export function stripeGateway(apiKey: string, fetchImpl?: typeof fetch): BillingGateway {
  const stripe = new Stripe(apiKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: fetchImpl === undefined ? 2 : 0,
    timeout: 20_000,
    appInfo: { name: 'Pilotbin' },
    ...(fetchImpl === undefined ? {} : { httpClient: Stripe.createFetchHttpClient(fetchImpl) }),
  });
  return {
    async createCustomer(input, idempotencyKey) {
      const customer = await stripe.customers.create(
        {
          name: input.name,
          ...(input.email === null ? {} : { email: input.email }),
          metadata: { companyId: input.companyId },
        },
        { idempotencyKey },
      );
      return { id: customer.id };
    },
    async deleteCustomer(id) {
      await stripe.customers.del(id);
    },
    async customerCurrency(id) {
      const customer = await stripe.customers.retrieve(id);
      if (customer.deleted === true) return null;
      const currency = customer.currency;
      return currency === 'usd' || currency === 'cad' ? currency : null;
    },
    async pricesByLookupKey(keys) {
      const list = await stripe.prices.list({
        lookup_keys: [...keys],
        expand: ['data.currency_options'],
        limit: 100,
      });
      return list.data.map((price) => {
        const amounts: Partial<Record<string, number>> = {};
        if (price.unit_amount !== null) amounts[price.currency] = price.unit_amount;
        for (const [currency, option] of Object.entries(price.currency_options ?? {})) {
          if (option.unit_amount !== null) amounts[currency] = option.unit_amount;
        }
        const interval: string | undefined = price.recurring?.interval;
        const view: PriceView = {
          id: price.id,
          lookupKey: price.lookup_key,
          active: price.active,
          interval: interval === 'month' || interval === 'year' ? interval : null,
          amounts,
        };
        return view;
      });
    },
    async createCheckoutSession(request, idempotencyKey) {
      const session = await stripe.checkout.sessions.create(
        {
          mode: 'subscription',
          customer: request.customerId,
          line_items: [{ price: request.priceId, quantity: 1 }],
          // Our own price in this currency, never Stripe's conversion (Adaptive Pricing off).
          currency: request.currency,
          adaptive_pricing: { enabled: false },
          // Explicitly off, so an account default can never turn on Managed Payments (Stripe as
          // merchant of record) for us (D-178 follow-up, item 5). The portal takes no such
          // parameter: it only manages subscriptions made here.
          managed_payments: { enabled: false },
          client_reference_id: request.companyId,
          subscription_data: {
            metadata: { companyId: request.companyId },
            ...(request.trialEndSeconds === null ? {} : { trial_end: request.trialEndSeconds }),
          },
          automatic_tax: { enabled: request.automaticTax },
          customer_update: { address: 'auto', name: 'auto' },
          billing_address_collection: 'required',
          tax_id_collection: { enabled: true },
          expires_at: request.expiresAtSeconds,
          success_url: request.successUrl,
          cancel_url: request.cancelUrl,
        },
        { idempotencyKey },
      );
      return { id: session.id, url: session.url };
    },
    async createPortalSession(customerId, returnUrl) {
      const session = await stripe.billingPortal.sessions.create({
        customer: customerId,
        return_url: returnUrl,
      });
      return { url: session.url };
    },
    async retrieveSubscription(id) {
      return subscriptionView(await stripe.subscriptions.retrieve(id));
    },
    verifyEvent(rawBody, signature, secret) {
      const event = stripe.webhooks.constructEvent(rawBody, signature, secret);
      return {
        id: event.id,
        type: event.type,
        subscriptionId: subscriptionIdOf(event.data.object),
      };
    },
  };
}
