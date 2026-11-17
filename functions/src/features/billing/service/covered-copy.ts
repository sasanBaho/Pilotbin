import type { PremiumBillingState, SubscriptionDoc } from '@pilotbin/shared';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';

/**
 * Premium covers up to 3 companies (D-200): the Firestore side of a covered company's copy of its
 * sponsor's billing fields. The rules live in @pilotbin/shared (premium-cover.ts).
 */

const ms = (t: { toMillis(): number } | undefined): number | null => t?.toMillis() ?? null;

/** A stored subscription's billing fields, its own status (a suspension shows as `suspended`). */
export function billingStateOf(sub: SubscriptionDoc): PremiumBillingState {
  return {
    status: sub.status,
    planId: sub.planId,
    planInterval: sub.planInterval ?? null,
    currency: sub.currency ?? null,
    currentPeriodStartMs: ms(sub.currentPeriodStart),
    currentPeriodEndMs: ms(sub.currentPeriodEnd),
    cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
    canceledAtMs: ms(sub.canceledAt),
    graceEndsAtMs: ms(sub.graceEndsAt),
    lastPaymentFailureAtMs: ms(sub.lastPaymentFailureAt),
  };
}

const tsOrDelete = (value: number | null) =>
  value === null ? FieldValue.delete() : Timestamp.fromMillis(value);

/**
 * The update that writes a copy onto an existing covered subscription. An operator's suspension of
 * the covered company itself wins: the copied status then waits in `suspendedFromStatus` (D-069).
 */
export function coveredCopyUpdate(
  copy: PremiumBillingState,
  stored: SubscriptionDoc,
  coveredBy: { companyId: string; companyName: string },
  nowMs: number,
): Record<string, unknown> {
  const suspended = stored.status === 'suspended';
  return {
    ...(suspended ? { suspendedFromStatus: copy.status } : { status: copy.status }),
    planId: copy.planId,
    planInterval: copy.planInterval ?? FieldValue.delete(),
    currency: copy.currency ?? FieldValue.delete(),
    currentPeriodStart: tsOrDelete(copy.currentPeriodStartMs),
    currentPeriodEnd: tsOrDelete(copy.currentPeriodEndMs),
    cancelAtPeriodEnd: copy.cancelAtPeriodEnd,
    canceledAt: tsOrDelete(copy.canceledAtMs),
    graceEndsAt: tsOrDelete(copy.graceEndsAtMs),
    lastPaymentFailureAt: tsOrDelete(copy.lastPaymentFailureAtMs),
    coveredBy,
    updatedAt: Timestamp.fromMillis(nowMs),
    version: stored.version + 1,
  };
}

/** The same copy as plain fields, for a covered subscription being created (nothing to delete). */
export function coveredCopyFields(copy: PremiumBillingState): Record<string, unknown> {
  const at = (value: number | null) => (value === null ? {} : Timestamp.fromMillis(value));
  const entry = (key: string, value: number | null) => (value === null ? {} : { [key]: at(value) });
  return {
    status: copy.status,
    planId: copy.planId,
    ...(copy.planInterval === null ? {} : { planInterval: copy.planInterval }),
    ...(copy.currency === null ? {} : { currency: copy.currency }),
    ...entry('currentPeriodStart', copy.currentPeriodStartMs),
    ...entry('currentPeriodEnd', copy.currentPeriodEndMs),
    cancelAtPeriodEnd: copy.cancelAtPeriodEnd,
    ...entry('canceledAt', copy.canceledAtMs),
    ...entry('graceEndsAt', copy.graceEndsAtMs),
    ...entry('lastPaymentFailureAt', copy.lastPaymentFailureAtMs),
  };
}

/** The copy as the access resolver reads it (the covered company's own status after the write). */
export function accessInputOf(
  copy: PremiumBillingState,
  stored: { status: SubscriptionDoc['status']; trialEndsAtMs: number },
) {
  return {
    status: stored.status === 'suspended' ? ('suspended' as const) : copy.status,
    trialEndsAtMs: stored.trialEndsAtMs,
    ...(copy.currentPeriodEndMs === null ? {} : { currentPeriodEndMs: copy.currentPeriodEndMs }),
    ...(copy.graceEndsAtMs === null ? {} : { graceEndsAtMs: copy.graceEndsAtMs }),
  };
}
