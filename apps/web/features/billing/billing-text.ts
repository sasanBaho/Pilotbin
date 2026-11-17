import {
  MAX_COVERED_COMPANIES,
  premiumIsLive,
  type BillingCurrency,
  type BillingInterval,
  type SubscriptionDoc,
} from '@pilotbin/shared';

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
  /** D-200: the company is included in another company's Premium. */
  coveredTitle: (sponsor: string) => `A payment for the Premium plan of ${sponsor} failed.`,
  coveredBody: (sponsor: string, by: string | null) =>
    by === null
      ? `Its managers need to update the card in ${sponsor} to keep making changes here.`
      : `Its managers need to update the card in ${sponsor} by ${by} to keep making changes here.`,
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
export function planFeatures(plan: {
  planId?: string;
  maxItems: number;
  maxMembers: number;
}): string[] {
  return [
    BILLING_MESSAGES.items(plan.maxItems),
    BILLING_MESSAGES.members(plan.maxMembers),
    // D-200: Premium includes up to 3 companies; the others, one.
    plan.planId === 'premium' ? 'Up to 3 companies, each with these limits' : '1 company',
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

const ownStatus = (sub: SubscriptionDoc) =>
  sub.status === 'suspended' ? sub.suspendedFromStatus : sub.status;

/** "A", "A and B". */
const joinNames = (names: readonly string[]) =>
  names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;

/**
 * D-200: this company is included in another company's Premium, which is still paid for: no
 * plan cards and no Subscribe here; billing is handled on that company's page.
 */
export function coveredLive(sub: SubscriptionDoc): boolean {
  const status = ownStatus(sub);
  return sub.coveredBy !== undefined && (status === 'active' || status === 'past_due');
}

/** D-200: the covered company's sentence, or null when it isn't covered. */
export function coveredLine(sub: SubscriptionDoc): string | null {
  if (sub.coveredBy === undefined) return null;
  const name = sub.coveredBy.companyName;
  return coveredLive(sub)
    ? `Included in the Premium plan of ${name}, whose managers handle billing on its Billing page.`
    : `The Premium plan of ${name} has ended, so this company is read-only. Choose a plan below, or ask a manager of ${name} to renew Premium.`;
}

/**
 * D-200: on a Premium company, the companies it includes, and when they would become read-only
 * (a scheduled change away from Premium, or a cancellation at the period's end). Null when it
 * includes none.
 */
export function coversLine(
  sub: SubscriptionDoc,
  timeZone: string | null,
  nowMs: number,
): string | null {
  // In quotes: a name may end in a period ("Harbor Co.") and the sentence goes on after it.
  const names = (sub.covers ?? []).map((c) => `“${c.companyName}”`);
  if (names.length === 0) return null;
  const list = joinNames(names);
  const they = names.length === 1 ? 'It becomes' : 'They become';
  const status = ownStatus(sub);
  if (sub.planId !== 'premium' || (status !== 'active' && status !== 'past_due')) {
    return `${list} ${names.length === 1 ? 'is' : 'are'} read-only until this company has Premium again.`;
  }
  const end = sub.currentPeriodEnd?.toMillis();
  if (sub.cancelAtPeriodEnd && end !== undefined) {
    return `Premium also includes ${list}. ${they} read-only on ${formatShortDate(end, timeZone)}, when Premium ends.`;
  }
  const change = sub.scheduledChange;
  if (change !== undefined && change.planId !== 'premium' && change.at.toMillis() > nowMs) {
    return `Premium also includes ${list}. ${they} read-only on ${formatShortDate(change.at.toMillis(), timeZone)}, when the change to ${planName(change.planId)} takes effect.`;
  }
  return `Premium also includes ${list}.`;
}

/**
 * D-200: how many more companies this company's Premium can include (0–2). Zero when it isn't
 * Premium, isn't paid (past due beyond its grace counts as not), is suspended, or is itself
 * included in another company's Premium. The server decides again when the company is created.
 */
export function premiumPlacesLeft(sub: SubscriptionDoc, nowMs: number): number {
  if (sub.coveredBy !== undefined) return 0;
  const live = premiumIsLive(
    {
      status: sub.status,
      planId: sub.planId,
      planInterval: sub.planInterval ?? null,
      currency: sub.currency ?? null,
      currentPeriodStartMs: sub.currentPeriodStart?.toMillis() ?? null,
      currentPeriodEndMs: sub.currentPeriodEnd?.toMillis() ?? null,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      canceledAtMs: sub.canceledAt?.toMillis() ?? null,
      graceEndsAtMs: sub.graceEndsAt?.toMillis() ?? null,
      lastPaymentFailureAtMs: sub.lastPaymentFailureAt?.toMillis() ?? null,
    },
    nowMs,
  );
  return live ? Math.max(0, MAX_COVERED_COMPANIES - (sub.covers?.length ?? 0)) : 0;
}
