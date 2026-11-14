import type { BillingCurrency, BillingInterval, SubscriptionDoc } from '@pilotbin/shared';

import { callableErrorCode, rateLimitedMessage } from '../../lib/errors/callable-error';
import { formatShortDate } from '../../lib/format/dates';

/** The billing page's words (D-178 §15), in one place for the page and its tests. */
export const BILLING_MESSAGES = {
  title: 'Billing',
  managersOnly: 'Only managers manage billing.',
  loading: 'Loading billing…',
  loadFailed: "We couldn't load billing. Check your connection and try again.",
  // Never a promise about the trial: it ends on its date whether or not billing is open.
  unavailable:
    "Paid plans aren't open yet, so there's nothing to subscribe to and nothing is charged.",
  currentPlan: 'Current plan',
  choose: 'Choose a plan',
  currency: 'Currency',
  interval: 'Billing period',
  monthly: 'Monthly',
  yearly: 'Yearly',
  subscribe: (plan: string) => `Subscribe to ${plan}`,
  manage: 'Manage billing',
  changePlan: 'Change plan',
  mostPopular: 'Most popular',
  save: (amount: string) => `Save ${amount}`,
  saveYearly: (amount: string) => `Save ${amount} a year`,
  manageHint: 'Update your card, cancel, or see invoices, on Stripe’s secure page.',
  opening: 'Opening Stripe…',
  checkoutDone: 'Payment received. Updating your plan…',
  checkoutSlow:
    'This is taking longer than usual. Refresh in a minute, or contact support@pilotbin.com.',
  checkoutCancelled: 'No payment was taken.',
  lockedCurrency: (currency: BillingCurrency) =>
    `Your company is billed in ${currency.toUpperCase()}.`,
  /** Automatic currency (D-178 follow-up): from the company's time zone, no choice. */
  currencyNote: (currency: BillingCurrency) =>
    currency === 'cad'
      ? 'Prices in Canadian dollars (CAD), from your company’s time zone in Settings.'
      : 'Prices in US dollars (USD), from your company’s time zone in Settings.',
  taxNote: 'Prices are per company. Taxes may apply.',
  items: (n: number) => `${n.toLocaleString('en-CA')} unique items`,
  members: (n: number) => `Up to ${String(n)} team members`,
  paidNote:
    'Card details go straight to Stripe, our payment processor: Pilotbin never sees or stores them.',
  // Refusals.
  alreadySubscribed: 'Your company already has a subscription. Use Manage billing to change it.',
  inProgress: (at: string) =>
    `Another manager is checking out right now. Try again after ${at} if they don't finish.`,
  deactivated: 'Reactivate the company in Settings to subscribe.',
  noAccount: 'Your company has no billing account yet. Choose a plan first.',
  /** The re-sign-in dialog's reason on this page (the app's own prompt, D-064). */
  reauthReason: 'For your security, confirm your sign-in before opening Stripe.',
  stillNotConfirmed:
    "We still couldn't confirm your sign-in. Sign out and sign in again, then try once more.",
  failed: "We couldn't open Stripe. Check your connection and try again.",
} as const;

/** The past-due banner under the header (D-178 slice 6), managers only. */
export const PAST_DUE_MESSAGES = {
  title: 'A payment failed.',
  updateCard: 'Update your card to keep making changes.',
  updateCardBy: 'Update your card by',
  toKeepChanges: 'to keep making changes.',
  link: 'Manage billing',
} as const;

/** The billing page's usage against the plan's limits (D-178 slice 6). */
export const USAGE_MESSAGES = {
  title: 'Usage',
  items: 'Items',
  members: 'Team members',
  storage: 'Photo and file storage',
  of: (used: string, limit: string) => `${used} of ${limit}`,
  pending: (n: number) =>
    n === 1 ? 'Includes 1 pending invite.' : `Includes ${String(n)} pending invites.`,
  upgrade: 'Upgrade to add more',
} as const;

export interface UsageRow {
  key: 'maxItems' | 'maxMembers' | 'maxStorageMb';
  label: string;
  used: number;
  limit: number;
  text: string;
  note?: string;
}

const MB = 1024 * 1024;

function storageText(bytes: number): string {
  const mb = bytes / MB;
  if (mb >= 1024) return `${(mb / 1024).toLocaleString('en-CA', { maximumFractionDigits: 1 })} GB`;
  return `${mb.toLocaleString('en-CA', { maximumFractionDigits: mb < 10 ? 1 : 0 })} MB`;
}

/**
 * Usage against each limit the plan has, in a fixed order: items, team members (pending invites
 * hold a place, as on the Members page), storage. A limit the plan doesn't set is left out.
 */
export function usageRows(
  usage: {
    itemCount: number;
    activeMemberCount: number;
    pendingInviteCount: number;
    storageBytes: number;
  },
  limits: Record<string, number>,
): UsageRow[] {
  const rows: UsageRow[] = [];
  const n = (value: number) => value.toLocaleString('en-CA');
  const items = limits['maxItems'];
  if (items !== undefined) {
    rows.push({
      key: 'maxItems',
      label: USAGE_MESSAGES.items,
      used: usage.itemCount,
      limit: items,
      text: USAGE_MESSAGES.of(n(usage.itemCount), n(items)),
    });
  }
  const members = limits['maxMembers'];
  if (members !== undefined) {
    const used = usage.activeMemberCount + usage.pendingInviteCount;
    rows.push({
      key: 'maxMembers',
      label: USAGE_MESSAGES.members,
      used,
      limit: members,
      text: USAGE_MESSAGES.of(n(used), n(members)),
      ...(usage.pendingInviteCount > 0
        ? { note: USAGE_MESSAGES.pending(usage.pendingInviteCount) }
        : {}),
    });
  }
  const storage = limits['maxStorageMb'];
  if (storage !== undefined) {
    rows.push({
      key: 'maxStorageMb',
      label: USAGE_MESSAGES.storage,
      used: usage.storageBytes,
      limit: storage * MB,
      text: USAGE_MESSAGES.of(storageText(usage.storageBytes), storageText(storage * MB)),
    });
  }
  return rows;
}

/** "$29 CAD", "$492 USD": whole amounts without cents, the currency always named. */
export function formatPrice(minor: number, currency: BillingCurrency): string {
  const amount = minor / 100;
  const text = Number.isInteger(amount)
    ? amount.toLocaleString('en-CA')
    : amount.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `$${text} ${currency.toUpperCase()}`;
}

export const intervalWord = (interval: BillingInterval) =>
  interval === 'month' ? '/month' : '/year';

const PLAN_NAMES: Record<string, string> = {
  trial: 'Free trial',
  starter: 'Starter',
  ultra: 'Ultra',
  premium: 'Premium',
};
export const planName = (planId: string) => PLAN_NAMES[planId] ?? planId;

/** Whether the company pays through Stripe now (so Manage billing, not plan cards). */
export function isPaying(sub: SubscriptionDoc): boolean {
  const status = sub.status === 'suspended' ? sub.suspendedFromStatus : sub.status;
  return sub.provider === 'stripe' && (status === 'active' || status === 'past_due');
}

/** One line on where the subscription stands, in the company's time zone. */
export function statusLine(sub: SubscriptionDoc, timeZone: string | null, nowMs: number): string {
  const on = (ms: number) => formatShortDate(ms, timeZone);
  if (sub.status === 'suspended') return 'Suspended by Pilotbin. Contact support.';
  if (sub.status === 'trialing') {
    return sub.trialEndsAt.toMillis() > nowMs
      ? `Trial ends ${on(sub.trialEndsAt.toMillis())}`
      : 'Trial ended';
  }
  if (sub.status === 'trial_expired') return 'Trial ended';
  if (sub.status === 'past_due') {
    return sub.graceEndsAt === undefined
      ? 'Payment failed: update your card in Manage billing'
      : `Payment failed: update your card by ${on(sub.graceEndsAt.toMillis())} to keep making changes`;
  }
  if (sub.status === 'canceled') return 'Ended';
  const end = sub.currentPeriodEnd?.toMillis();
  if (end === undefined) return 'Active';
  return sub.cancelAtPeriodEnd ? `Ends ${on(end)}` : `Renews ${on(end)}`;
}

// The billing page redesign (D-178 follow-up) -------------------------------------------------

export type BadgeTone = 'trial' | 'info' | 'success' | 'warning' | 'danger' | 'neutral';
export interface StatusBadge {
  label: string;
  tone: BadgeTone;
}

/** Stripe is in its trial period for a plan already chosen (subscribed during the free trial). */
const stripeTrialing = (sub: SubscriptionDoc) =>
  sub.status === 'active' && sub.providerStatus === 'trialing';

/** The badge beside the plan's name: Trial, Active, Past due, Canceling, and the rarer ones. */
export function statusBadge(sub: SubscriptionDoc): StatusBadge {
  if (sub.status === 'suspended') return { label: 'Suspended', tone: 'danger' };
  if (sub.status === 'trialing' || stripeTrialing(sub)) {
    return sub.cancelAtPeriodEnd
      ? { label: 'Canceling', tone: 'warning' }
      : { label: 'Trial', tone: 'trial' };
  }
  if (sub.status === 'trial_expired') return { label: 'Trial ended', tone: 'warning' };
  if (sub.status === 'past_due') return { label: 'Past due', tone: 'danger' };
  if (sub.status === 'canceled') return { label: 'Ended', tone: 'neutral' };
  return sub.cancelAtPeriodEnd
    ? { label: 'Canceling', tone: 'warning' }
    : { label: 'Active', tone: 'success' };
}

/** When the trial ends, while one runs (the free trial, or Stripe's carried one); else null. */
export function trialEndMs(sub: SubscriptionDoc, nowMs: number): number | null {
  const end =
    sub.status === 'trialing'
      ? sub.trialEndsAt.toMillis()
      : stripeTrialing(sub)
        ? (sub.currentPeriodEnd?.toMillis() ?? null)
        : null;
  return end !== null && end > nowMs ? end : null;
}

/** "$492 CAD/year". */
export const priceText = (minor: number, currency: BillingCurrency, interval: BillingInterval) =>
  `${formatPrice(minor, currency)}${intervalWord(interval)}`;

/**
 * The plan card's one plain sentence: "Renews Thu 19 Nov", "Your trial ends Thu 19 Nov, then
 * $492 CAD/year", and the rest. `price` is the plan's price text, or null when there is none.
 */
export function summaryLine(
  sub: SubscriptionDoc,
  timeZone: string | null,
  nowMs: number,
  price: string | null,
): string {
  const on = (ms: number) => formatShortDate(ms, timeZone);
  const trialEnd = trialEndMs(sub, nowMs);
  if (sub.status === 'suspended') return 'Suspended by Pilotbin. Contact support.';
  if (trialEnd !== null) {
    if (sub.cancelAtPeriodEnd) return `Your trial ends ${on(trialEnd)}; the plan won’t start.`;
    return price === null || sub.status === 'trialing'
      ? `Your trial ends ${on(trialEnd)}.`
      : `Your trial ends ${on(trialEnd)}, then ${price}.`;
  }
  if (sub.status === 'trialing' || sub.status === 'trial_expired') {
    return 'Your trial has ended. Choose a plan to keep making changes.';
  }
  if (sub.status === 'past_due') return statusLine(sub, timeZone, nowMs);
  if (sub.status === 'canceled')
    return 'Your plan has ended. Choose a plan to keep making changes.';
  const end = sub.currentPeriodEnd?.toMillis();
  if (end === undefined) return 'Active';
  return sub.cancelAtPeriodEnd ? `Ends ${on(end)}; it won’t renew.` : `Renews ${on(end)}`;
}

/**
 * The plan change Stripe has scheduled (D-196), as one sentence: "Changes to Starter, billed
 * monthly, on Mon 14 Dec. You keep Premium until then." Null when none is pending, when it has
 * already come, or when the plan is ending anyway (canceling says it instead).
 */
export function scheduledChangeLine(
  sub: SubscriptionDoc,
  timeZone: string | null,
  nowMs: number,
): string | null {
  const change = sub.scheduledChange;
  if (change === undefined || sub.provider !== 'stripe' || sub.cancelAtPeriodEnd) return null;
  const status = sub.status === 'suspended' ? sub.suspendedFromStatus : sub.status;
  if (status !== 'active' && status !== 'past_due') return null;
  const atMs = change.at.toMillis();
  if (atMs <= nowMs) return null;
  const billed = change.planInterval === 'month' ? 'monthly' : 'yearly';
  const keep =
    change.planId === sub.planId
      ? `${sub.planInterval === 'year' ? 'yearly' : 'monthly'} billing`
      : planName(sub.planId);
  return `Changes to ${planName(change.planId)}, billed ${billed}, on ${formatShortDate(atMs, timeZone)}. You keep ${keep} until then.`;
}

/** "12 days left" (the trial). */
export const daysLeftText = (days: number) =>
  days === 1 ? '1 day left' : `${String(days)} days left`;

/** What a year costs less than twelve months, in minor units; null when it isn't cheaper. */
export function yearlySaving(prices: { month: number; year: number } | undefined): number | null {
  if (prices === undefined) return null;
  const saving = prices.month * 12 - prices.year;
  return saving > 0 ? saving : null;
}

/** The plan cards' short checklist: the plan's own limits, then what every plan includes. */
export function planFeatures(plan: { maxItems: number; maxMembers: number }): string[] {
  return [
    BILLING_MESSAGES.items(plan.maxItems),
    BILLING_MESSAGES.members(plan.maxMembers),
    'Low-stock email alerts',
    'Orders, follow-ups and history',
    'Import and Excel export',
  ];
}

/** The plan card in the middle of the three. */
export const MOST_POPULAR = 'ultra';

/** A refused billing call, in words; never the code. */
export function billingErrorText(error: unknown, timeZone: string | null): string {
  switch (callableErrorCode(error)) {
    case 'BILLING_UNAVAILABLE':
      return BILLING_MESSAGES.unavailable;
    case 'ALREADY_SUBSCRIBED':
      return BILLING_MESSAGES.alreadySubscribed;
    case 'CHECKOUT_IN_PROGRESS': {
      const at = (error as { details?: { availableAtMs?: unknown } } | null)?.details
        ?.availableAtMs;
      return BILLING_MESSAGES.inProgress(
        typeof at === 'number'
          ? new Date(at).toLocaleTimeString('en-CA', {
              hour: 'numeric',
              minute: '2-digit',
              ...(timeZone === null ? {} : { timeZone }),
            })
          : 'a few minutes',
      );
    }
    case 'COMPANY_DEACTIVATED':
      return BILLING_MESSAGES.deactivated;
    case 'NO_BILLING_ACCOUNT':
      return BILLING_MESSAGES.noAccount;
    case 'RECENT_SIGN_IN_REQUIRED':
      return BILLING_MESSAGES.stillNotConfirmed;
    case 'RATE_LIMITED':
      return rateLimitedMessage(error);
    default:
      return BILLING_MESSAGES.failed;
  }
}
