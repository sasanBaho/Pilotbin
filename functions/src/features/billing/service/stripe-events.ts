import { randomUUID } from 'node:crypto';

import {
  BILLING_EVENT_RETENTION_DAYS,
  companyDocSchema,
  coveredCopy,
  isCompanyId,
  isPaidPlanId,
  mapStripeSubscription,
  paymentFailedEventId,
  resolveCompanyAccess,
  stripeCustomerDocSchema,
  subscriptionDocSchema,
  type BillingEventOutcome,
  type Clock,
  type CompanyDoc,
  type CompanyId,
  type PremiumBillingState,
  type StripeBillingFields,
  type SubscriptionDoc,
} from '@pilotbin/shared';
import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import { writeJobAudit } from '../../../core/audit';
import { AppError } from '../../../core/errors';
import { parsePlatformConfig, platformConfigRef } from '../../../core/platform-config';
import {
  billingEventRef,
  companyEventRefFor,
  companyRefFor,
  deletedCompanyRef,
  stripeCustomerRef,
  subscriptionRefFor,
} from '../repo/billing-refs';
import type { BillingGateway, WebhookEventView } from '../stripe-gateway';
import { accessInputOf, coveredCopyUpdate } from './covered-copy';

/** The events the endpoint subscribes to (D-178 §8.3); anything else is answered and ignored. */
export const HANDLED_EVENT_TYPES = [
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.paid',
  'invoice.payment_failed',
  // D-196: a change to an existing schedule (another downgrade, or undoing one) touches only the
  // schedule, so only these say so. Each re-reads the subscription like the rest.
  'subscription_schedule.created',
  'subscription_schedule.updated',
  'subscription_schedule.released',
  'subscription_schedule.canceled',
  'subscription_schedule.completed',
] as const;

/** Used when platformConfig has no graceDays (it is seeded at 7). */
export const DEFAULT_GRACE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface StripeEventDeps {
  gateway: BillingGateway;
  clock: Clock;
}

export type StripeEventOutcome = BillingEventOutcome | 'duplicate';

export interface StripeEventResult {
  outcome: StripeEventOutcome;
  companyId?: CompanyId;
  /** Unpaid or paused, or a second subscription: logged for the operator. */
  alert?: 'unexpected_status' | 'duplicate_subscription' | 'unknown_customer';
}

const LIVE = new Set(['active', 'past_due']);
/** Stripe statuses of a subscription that is billing, or may yet start to. */
const STILL_BILLING = new Set(['active', 'trialing', 'past_due', 'incomplete']);

function eventRecord(
  event: WebhookEventView,
  outcome: BillingEventOutcome,
  nowMs: number,
  extra: { companyId?: CompanyId; subscriptionId?: string | null } = {},
) {
  return {
    type: event.type,
    outcome,
    ...(extra.companyId === undefined ? {} : { companyId: extra.companyId }),
    ...(extra.subscriptionId ? { subscriptionId: extra.subscriptionId } : {}),
    receivedAt: Timestamp.fromMillis(nowMs),
    expiresAt: Timestamp.fromMillis(nowMs + BILLING_EVENT_RETENTION_DAYS * DAY_MS),
  };
}

/** Records an event handled outside a transaction; a second delivery finds it and stops. */
async function recordOutside(
  event: WebhookEventView,
  outcome: BillingEventOutcome,
  nowMs: number,
): Promise<void> {
  await db().runTransaction(async (tx: Transaction) => {
    const ref = billingEventRef(event.id);
    if (!(await tx.get(ref)).exists) tx.create(ref, eventRecord(event, outcome, nowMs));
  });
}

const tsOrDelete = (msValue: number | null) =>
  msValue === null ? FieldValue.delete() : Timestamp.fromMillis(msValue);

/** The subscription document's new fields, from the mapping (null removes a field). */
function subscriptionWrite(
  fields: StripeBillingFields,
  stored: SubscriptionDoc,
  event: WebhookEventView,
  nowMs: number,
  syncedAtMs: number,
): Record<string, unknown> {
  const suspended = stored.status === 'suspended';
  return {
    // An operator's suspension wins: Stripe's state waits in suspendedFromStatus (D-069).
    ...(suspended ? { suspendedFromStatus: fields.status } : { status: fields.status }),
    planId: fields.planId,
    planInterval: fields.planInterval,
    currency: fields.currency,
    currentPeriodStart: tsOrDelete(fields.currentPeriodStartMs),
    currentPeriodEnd: Timestamp.fromMillis(fields.currentPeriodEndMs),
    cancelAtPeriodEnd: fields.cancelAtPeriodEnd,
    canceledAt: tsOrDelete(fields.canceledAtMs),
    graceEndsAt: tsOrDelete(fields.graceEndsAtMs),
    lastPaymentFailureAt: tsOrDelete(fields.lastPaymentFailureAtMs),
    provider: 'stripe',
    providerCustomerId: fields.providerCustomerId,
    providerSubscriptionId: fields.providerSubscriptionId,
    providerPriceId: fields.providerPriceId,
    providerStatus: fields.providerStatus,
    // D-196: absent when the schedule couldn't be read, so the stored notice stays as it is.
    ...(fields.scheduledChange === undefined
      ? {}
      : {
          scheduledChange:
            fields.scheduledChange === null
              ? FieldValue.delete()
              : {
                  planId: fields.scheduledChange.planId,
                  planInterval: fields.scheduledChange.planInterval,
                  at: Timestamp.fromMillis(fields.scheduledChange.atMs),
                },
        }),
    providerSyncedAt: Timestamp.fromMillis(syncedAtMs),
    lastProviderEventId: event.id,
    lastProviderEventAt: Timestamp.fromMillis(nowMs),
    checkoutPending: FieldValue.delete(),
    updatedAt: Timestamp.fromMillis(nowMs),
    version: stored.version + 1,
  };
}

/** The sponsor's new billing state, as the companies it covers copy it (D-200). */
function premiumStateOf(fields: StripeBillingFields): PremiumBillingState {
  return {
    status: fields.status,
    planId: fields.planId,
    planInterval: fields.planInterval,
    currency: fields.currency,
    currentPeriodStartMs: fields.currentPeriodStartMs,
    currentPeriodEndMs: fields.currentPeriodEndMs,
    cancelAtPeriodEnd: fields.cancelAtPeriodEnd,
    canceledAtMs: fields.canceledAtMs,
    graceEndsAtMs: fields.graceEndsAtMs,
    lastPaymentFailureAtMs: fields.lastPaymentFailureAtMs,
  };
}

interface CoveredRead {
  companyId: CompanyId;
  company: CompanyDoc;
  subscription: SubscriptionDoc;
}

/**
 * The companies a sponsor covers (D-200), read in the webhook's transaction before any write. A
 * company deleted since (no document, a tombstone or a deletion in progress), or one no longer
 * covered by this sponsor, is left out, and so drops from the sponsor's list.
 */
async function readCovered(
  tx: Transaction,
  sponsorId: CompanyId,
  covers: SubscriptionDoc['covers'],
): Promise<CoveredRead[]> {
  const ids = (covers ?? []).map((c) => c.companyId).filter(isCompanyId);
  if (ids.length === 0) return [];
  const snaps = await tx.getAll(
    ...ids.flatMap((id) => [companyRefFor(id), subscriptionRefFor(id), deletedCompanyRef(id)]),
  );
  const out: CoveredRead[] = [];
  ids.forEach((companyId, i) => {
    const company = companyDocSchema.safeParse(snaps[i * 3]?.data());
    const subscription = subscriptionDocSchema.safeParse(snaps[i * 3 + 1]?.data());
    if (
      company.success &&
      subscription.success &&
      snaps[i * 3 + 2]?.exists !== true &&
      company.data.status !== 'deletion_pending' &&
      subscription.data.coveredBy?.companyId === sponsorId
    ) {
      out.push({ companyId, company: company.data, subscription: subscription.data });
    }
  });
  return out;
}

/** The stored subscription as it will read after the write, for the access hint. */
function afterWrite(stored: SubscriptionDoc, fields: StripeBillingFields) {
  const status = stored.status === 'suspended' ? 'suspended' : fields.status;
  return {
    status,
    trialEndsAtMs: stored.trialEndsAt.toMillis(),
    currentPeriodEndMs: fields.currentPeriodEndMs,
    ...(fields.graceEndsAtMs === null ? {} : { graceEndsAtMs: fields.graceEndsAtMs }),
  };
}

/**
 * One verified Stripe event (D-178 §8.4). The event is only a signal: the subscription is fetched
 * fresh from Stripe, so events arriving out of order or twice can't leave old state behind. Then
 * one transaction writes the subscription, the company's access hint, the audit entry and the
 * event's record together. Throws on anything Stripe should retry (the handler answers 500).
 */
export async function processStripeEvent(
  event: WebhookEventView,
  deps: StripeEventDeps,
): Promise<StripeEventResult> {
  const nowMs = deps.clock.now().getTime();
  if ((await billingEventRef(event.id).get()).exists) return { outcome: 'duplicate' };
  if (
    !(HANDLED_EVENT_TYPES as readonly string[]).includes(event.type) ||
    event.subscriptionId === null
  ) {
    await recordOutside(event, 'ignored', nowMs);
    return { outcome: 'ignored' };
  }

  // Outside the transaction (no side effects inside it): Stripe's current state, and when we saw it.
  const syncedAtMs = deps.clock.now().getTime();
  const view = await deps.gateway.retrieveSubscription(event.subscriptionId);

  const mapping = stripeCustomerDocSchema.safeParse(
    (await stripeCustomerRef(view.customerId).get()).data(),
  );
  if (!mapping.success || !isCompanyId(mapping.data.companyId)) {
    await recordOutside(event, 'unknown_customer', nowMs);
    return { outcome: 'unknown_customer', alert: 'unknown_customer' };
  }
  const companyId = mapping.data.companyId;

  return db().runTransaction(async (tx: Transaction): Promise<StripeEventResult> => {
    const [eventSnap, companySnap, tombstoneSnap, subSnap, configSnap] = await tx.getAll(
      billingEventRef(event.id),
      companyRefFor(companyId),
      deletedCompanyRef(companyId),
      subscriptionRefFor(companyId),
      platformConfigRef(),
    );
    if (eventSnap?.exists === true) return { outcome: 'duplicate', companyId };
    const record = (outcome: BillingEventOutcome) =>
      tx.create(
        billingEventRef(event.id),
        eventRecord(event, outcome, nowMs, { companyId, subscriptionId: view.id }),
      );

    // Gone: no company document, a tombstone (D-177), or a deletion in progress. Nothing of
    // billing is ever written for it again. A company document that fails its schema is not
    // "gone": that's an error, and Stripe retries.
    if (tombstoneSnap?.exists === true || companySnap?.exists !== true) {
      record('company_gone');
      return { outcome: 'company_gone', companyId };
    }
    const company = companyDocSchema.safeParse(companySnap.data());
    if (!company.success) throw new AppError('INTERNAL', 'company_malformed');
    if (company.data.status === 'deletion_pending') {
      record('company_gone');
      return { outcome: 'company_gone', companyId };
    }
    const parsed = subscriptionDocSchema.safeParse(subSnap?.data());
    if (!parsed.success) throw new AppError('INTERNAL', 'subscription_malformed');
    const stored = parsed.data;

    // A second live subscription for one company (two Checkouts at once): keep the first.
    const storedLive =
      LIVE.has(stored.status) ||
      (stored.status === 'suspended' &&
        stored.suspendedFromStatus !== undefined &&
        LIVE.has(stored.suspendedFromStatus));
    if (
      stored.providerSubscriptionId !== undefined &&
      stored.providerSubscriptionId !== view.id &&
      storedLive &&
      LIVE.has(view.status === 'trialing' ? 'active' : view.status)
    ) {
      record('duplicate_subscription');
      return { outcome: 'duplicate_subscription', companyId, alert: 'duplicate_subscription' };
    }
    // An older subscription ending (or one never ours, ended) says nothing about the one we
    // store: before 2026-11-16 its deletion overwrote the current subscription with "canceled".
    if (
      stored.providerSubscriptionId !== undefined &&
      stored.providerSubscriptionId !== view.id &&
      !STILL_BILLING.has(view.status)
    ) {
      record('old_subscription');
      return { outcome: 'old_subscription', companyId };
    }
    // The ordering guard: a later fetch has already been written.
    if (stored.providerSyncedAt !== undefined && stored.providerSyncedAt.toMillis() > syncedAtMs) {
      record('stale');
      return { outcome: 'stale', companyId };
    }

    const config = parsePlatformConfig(configSnap);
    const result = mapStripeSubscription(
      {
        status: stored.status,
        graceEndsAtMs: stored.graceEndsAt?.toMillis() ?? null,
        lastPaymentFailureAtMs: stored.lastPaymentFailureAt?.toMillis() ?? null,
        plan:
          isPaidPlanId(stored.planId) &&
          stored.planInterval !== undefined &&
          stored.currency !== undefined
            ? { planId: stored.planId, interval: stored.planInterval, currency: stored.currency }
            : null,
      },
      view,
      nowMs,
      config.graceDays ?? DEFAULT_GRACE_DAYS,
    );
    if (result.kind === 'ignore') {
      record('ignored');
      return { outcome: 'ignored', companyId };
    }
    if (result.kind === 'error') throw new AppError('INTERNAL', `stripe_${result.reason}`);
    const { fields } = result;

    // D-200: the companies this one's Premium covers follow it; and a covered company that now
    // has its own subscription leaves its sponsor (its place is free again). Reads first.
    const covered = await readCovered(tx, companyId, stored.covers);
    const formerSponsor =
      stored.coveredBy !== undefined && isCompanyId(stored.coveredBy.companyId)
        ? subscriptionDocSchema.safeParse(
            (await tx.get(subscriptionRefFor(stored.coveredBy.companyId))).data(),
          )
        : null;

    tx.update(subscriptionRefFor(companyId), {
      ...subscriptionWrite(fields, stored, event, nowMs, syncedAtMs),
      ...(stored.covers === undefined
        ? {}
        : {
            covers: covered.map((c) => ({ companyId: c.companyId, companyName: c.company.name })),
          }),
      ...(stored.coveredBy === undefined ? {} : { coveredBy: FieldValue.delete() }),
    });
    if (stored.coveredBy !== undefined && formerSponsor?.success === true) {
      tx.update(subscriptionRefFor(stored.coveredBy.companyId), {
        covers: (formerSponsor.data.covers ?? []).filter((c) => c.companyId !== companyId),
        updatedAt: Timestamp.fromMillis(nowMs),
        version: formerSponsor.data.version + 1,
      });
    }
    const sponsorState = premiumStateOf(fields);
    for (const c of covered) {
      const copy = coveredCopy(sponsorState, nowMs);
      tx.update(
        subscriptionRefFor(c.companyId),
        coveredCopyUpdate(
          copy,
          c.subscription,
          { companyId, companyName: company.data.name },
          nowMs,
        ),
      );
      const coveredAccess = resolveCompanyAccess(
        c.company.status,
        accessInputOf(copy, {
          status: c.subscription.status,
          trialEndsAtMs: c.subscription.trialEndsAt.toMillis(),
        }),
        nowMs,
        config.webhookToleranceHours,
      );
      if (c.company.accessMode !== coveredAccess.mode) {
        tx.update(companyRefFor(c.companyId), {
          accessMode: coveredAccess.mode,
          accessModeUpdatedAt: Timestamp.fromMillis(nowMs),
        });
      }
      const was =
        c.subscription.status === 'suspended'
          ? c.subscription.suspendedFromStatus
          : c.subscription.status;
      if (was !== copy.status) {
        writeJobAudit(tx, c.companyId, 'system', {
          action: 'billing.subscription_changed',
          summary: 'The subscription changed',
          targetType: 'company',
          targetId: c.companyId,
          metadata: {
            from: was ?? 'none',
            to: copy.status,
            planId: copy.planId,
            includedIn: company.data.name,
          },
          requestId: randomUUID(),
        });
      }
    }
    const access = resolveCompanyAccess(
      company.data.status,
      afterWrite(stored, fields),
      nowMs,
      config.webhookToleranceHours,
    );
    if (company.data.accessMode !== access.mode) {
      tx.update(companyRefFor(companyId), {
        accessMode: access.mode,
        accessModeUpdatedAt: Timestamp.fromMillis(nowMs),
      });
    }
    const before = stored.status === 'suspended' ? stored.suspendedFromStatus : stored.status;
    if (
      before !== fields.status ||
      stored.planId !== fields.planId ||
      stored.planInterval !== fields.planInterval ||
      stored.cancelAtPeriodEnd !== fields.cancelAtPeriodEnd
    ) {
      writeJobAudit(tx, companyId, 'system', {
        action: 'billing.subscription_changed',
        summary: 'The subscription changed',
        targetType: 'company',
        targetId: companyId,
        metadata: {
          from: before ?? 'none',
          to: fields.status,
          planId: fields.planId,
          interval: fields.planInterval,
          currency: fields.currency,
          cancelAtPeriodEnd: fields.cancelAtPeriodEnd,
        },
        requestId: randomUUID(),
      });
    }
    // D-178 slice 6: a new failed-payment episode (the grace period starts) is an event for the
    // notifications pipeline, once: its ID is when the episode started, and a later event of the
    // same episode keeps that time.
    const failedAtMs = fields.status === 'past_due' ? fields.lastPaymentFailureAtMs : null;
    if (failedAtMs !== null && failedAtMs !== stored.lastPaymentFailureAt?.toMillis()) {
      const eventId = paymentFailedEventId(failedAtMs);
      tx.set(companyEventRefFor(companyId, eventId), {
        type: 'billing.payment_failed',
        dedupeKey: eventId,
        payload: {
          companyId,
          planId: fields.planId,
          failedAt: failedAtMs,
          ...(fields.graceEndsAtMs === null ? {} : { graceEndsAt: fields.graceEndsAtMs }),
        },
        createdAt: Timestamp.fromMillis(nowMs),
        processing: 'pending',
      });
    }
    record('applied');
    return {
      outcome: 'applied',
      companyId,
      ...(result.unexpected ? { alert: 'unexpected_status' as const } : {}),
    };
  });
}
