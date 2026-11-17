import { z } from 'zod';

import { BILLING_CURRENCIES, BILLING_INTERVALS, PAID_PLAN_IDS } from '../billing/catalog';
import { requestIdSchema, timestampSchema } from './common';
import { companyIdSchema } from './ids';

/**
 * Stripe's object IDs as we store them: `cus_…`, `sub_…`, `evt_…`, `cs_…`. Test-mode IDs have
 * more underscores (`cs_test_a1B2…`), so they're allowed after the prefix.
 */
const stripeIdSchema = (prefix: string) =>
  z.string().regex(new RegExp(`^${prefix}_[A-Za-z0-9_]{1,250}$`));

export const stripeCustomerIdSchema = stripeIdSchema('cus');
export const stripeEventIdSchema = stripeIdSchema('evt');

/** What the webhook did with one event (D-178 §8.4); no personal data. */
export const BILLING_EVENT_OUTCOMES = [
  'applied',
  'stale',
  'ignored',
  'company_gone',
  'unknown_customer',
  'duplicate_subscription',
  /** An older subscription of the company's ended; the stored one is untouched (2026-11-16). */
  'old_subscription',
] as const;
export type BillingEventOutcome = (typeof BILLING_EVENT_OUTCOMES)[number];

/** billingEvents/{eventId} (D-017, D-178): one per Stripe event handled; a 90-day TTL. */
export const billingEventDocSchema = z.strictObject({
  type: z.string().regex(/^[a-z_.]{1,80}$/),
  outcome: z.enum(BILLING_EVENT_OUTCOMES),
  companyId: companyIdSchema.optional(),
  subscriptionId: stripeIdSchema('sub').optional(),
  receivedAt: timestampSchema,
  expiresAt: timestampSchema,
});
export type BillingEventDoc = z.infer<typeof billingEventDocSchema>;

/** How long a handled event's record is kept (the TTL policy deletes it). */
export const BILLING_EVENT_RETENTION_DAYS = 90;

/** stripeCustomers/{customerId} (D-178 §6): the server's own map from a customer to its company. */
export const stripeCustomerDocSchema = z.strictObject({
  companyId: companyIdSchema,
  createdAt: timestampSchema,
});
export type StripeCustomerDoc = z.infer<typeof stripeCustomerDocSchema>;

/** A manager's Checkout in progress (D-178 §7.1): holds the company's slot until it expires. */
export const checkoutPendingSchema = z.strictObject({
  sessionId: stripeIdSchema('cs'),
  by: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  expiresAt: timestampSchema,
});

// Callables ------------------------------------------------------------------------------------

export const createCheckoutSessionInputSchema = z.strictObject({
  companyId: companyIdSchema,
  planId: z.enum(PAID_PLAN_IDS),
  interval: z.enum(BILLING_INTERVALS),
  /**
   * Ignored (automatic currency, D-178 follow-up): the server decides from the company's saved
   * time zone, or the currency Stripe already fixed. Accepted only so an older app still works.
   */
  currency: z.enum(BILLING_CURRENCIES).optional(),
  requestId: requestIdSchema,
});
export type CreateCheckoutSessionInput = z.input<typeof createCheckoutSessionInputSchema>;

/** Only Stripe's own hosted pages are ever handed back for the browser to open. */
export const checkoutUrlSchema = z.url().regex(/^https:\/\/checkout\.stripe\.com\//);
export const portalUrlSchema = z.url().regex(/^https:\/\/billing\.stripe\.com\//);

export const createCheckoutSessionResultSchema = z.strictObject({
  url: checkoutUrlSchema,
  /** The currency Checkout charges in: a company that subscribed before keeps its currency. */
  currency: z.enum(BILLING_CURRENCIES),
});
export type CreateCheckoutSessionResult = z.infer<typeof createCheckoutSessionResultSchema>;

export const createPortalSessionInputSchema = z.strictObject({
  companyId: companyIdSchema,
  /** `change_plan`: open the portal straight on its plan change (the billing page's Change plan). */
  flow: z.enum(['change_plan']).optional(),
});
export type CreatePortalSessionInput = z.input<typeof createPortalSessionInputSchema>;
export const createPortalSessionResultSchema = z.strictObject({ url: portalUrlSchema });
export type CreatePortalSessionResult = z.infer<typeof createPortalSessionResultSchema>;

export const getBillingPlansInputSchema = z.strictObject({ companyId: companyIdSchema });
export type GetBillingPlansInput = z.input<typeof getBillingPlansInputSchema>;

const amountsSchema = z.strictObject({
  month: z.number().int().min(0),
  year: z.number().int().min(0),
});

/** The billing page's plan cards: limits from the plan documents, prices from Stripe. */
export const getBillingPlansResultSchema = z.strictObject({
  /** `featureFlags.billingCheckout`: off, the page says billing isn't open yet. */
  checkoutEnabled: z.boolean(),
  /** The company's currency once it has subscribed (one currency per Stripe customer). */
  lockedCurrency: z.enum(BILLING_CURRENCIES).nullable(),
  /**
   * The currency the page shows and Checkout charges: the fixed one, else CAD for a Canadian
   * time zone and USD otherwise (`effectiveBillingCurrency`). No customer choice.
   */
  currency: z.enum(BILLING_CURRENCIES),
  plans: z.array(
    z.strictObject({
      planId: z.enum(PAID_PLAN_IDS),
      name: z.string().min(1).max(60),
      maxItems: z.number().int().min(0),
      maxMembers: z.number().int().min(0),
      /** Minor units (cents) per currency and interval; absent when Stripe lacks that price. */
      prices: z.strictObject({ usd: amountsSchema.optional(), cad: amountsSchema.optional() }),
    }),
  ),
});
export type GetBillingPlansResult = z.infer<typeof getBillingPlansResultSchema>;
