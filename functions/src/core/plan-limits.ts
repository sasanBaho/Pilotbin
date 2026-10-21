import {
  effectiveLimits,
  planDocSchema,
  subscriptionDocSchema,
  withinLimit,
  type PlanLimitKey,
  type PlanLimits,
} from '@pilotbin/shared';
import type { DocumentReference, DocumentSnapshot, Transaction } from 'firebase-admin/firestore';

import { db } from './admin';
import type { CompanyContext } from './company-context';
import { AppError } from './errors';
import { companyCollection } from './repo';

type ReadDoc = (ref: DocumentReference) => Promise<DocumentSnapshot>;

/** plans/{planId}: top-level, server-only (D-050). The ID comes from the validated subscription. */
function planRef(planId: string): DocumentReference {
  return db().doc(`plans/${planId}`);
}

/**
 * The company's effective plan limits (D-061): `billing/subscription.planId` names the plan (the
 * company's own `planId` is a display copy and is not read here), and `subscription.limitOverrides`
 * win per key. A missing or malformed subscription or plan fails closed with INTERNAL (D-031), so
 * the operation is refused before it writes anything. An inactive plan still applies: inactive
 * means "not offered to new subscriptions".
 */
export async function readPlanLimits(
  context: CompanyContext,
  read: ReadDoc = (ref) => ref.get(),
): Promise<PlanLimits> {
  const subscription = await read(companyCollection(context, 'billing').doc('subscription'));
  const sub = subscriptionDocSchema.safeParse(
    subscription.exists ? subscription.data() : undefined,
  );
  if (!sub.success) throw new AppError('INTERNAL', 'subscription_unavailable');
  const plan = await read(planRef(sub.data.planId));
  const parsedPlan = planDocSchema.safeParse(plan.exists ? plan.data() : undefined);
  if (!parsedPlan.success) throw new AppError('INTERNAL', 'plan_unavailable');
  return effectiveLimits(parsedPlan.data, sub.data.limitOverrides);
}

/** The same read inside a write transaction, so the limit and the write are consistent. */
export function readPlanLimitsInTransaction(
  tx: Transaction,
  context: CompanyContext,
): Promise<PlanLimits> {
  return readPlanLimits(context, (ref) => tx.get(ref));
}

/**
 * Refuses with PLAN_LIMIT_EXCEEDED unless `current + adding` stays within the limit. `current`
 * comes from a server-owned usage counter; anything that is not a non-negative integer fails
 * closed (INTERNAL) rather than being treated as 0.
 */
export function assertWithinLimit(
  limits: PlanLimits,
  key: PlanLimitKey,
  current: unknown,
  adding = 1,
): void {
  if (typeof current !== 'number' || !Number.isInteger(current) || current < 0) {
    throw new AppError('INTERNAL', `invalid_usage_${key}`);
  }
  if (!withinLimit(limits[key], current, adding)) {
    throw new AppError('PLAN_LIMIT_EXCEEDED', `limit_${key}`);
  }
}
