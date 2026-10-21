import { randomUUID } from 'node:crypto';

import {
  companyDocSchema,
  isCompanyId,
  resolveAccessMode,
  subscriptionDocSchema,
  systemClock,
  trialExpiredEventId,
  type Clock,
  type CompanyId,
} from '@pilotbin/shared';
import { Timestamp, type Firestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import { writeJobAudit } from '../../../core/audit';
import { jobCompanyCollection, jobCompanyDoc } from '../../../core/repo';

/** D-069 decision 11. */
export const SWEEP_PAGE_SIZE = 100;
export const SWEEP_MAX_PER_RUN = 2000;

export interface SweepResult {
  expired: number;
  /** Extended, suspended or otherwise no longer due by the time its transaction ran. */
  skipped: number;
  /** Not a companies/{cid}/billing/subscription path, or a subscription that fails its schema. */
  malformed: number;
  failed: number;
  /** The run stopped at maxPerRun with a full last page: the next run continues. */
  moreRemaining: boolean;
}

export interface OverduePage {
  docs: Array<Pick<QueryDocumentSnapshot, 'ref'>>;
}

/** One page of overdue trials after `cursor`, oldest end first. */
export type FindOverdue = (
  now: Date,
  cursor: Pick<QueryDocumentSnapshot, 'ref'> | undefined,
  limit: number,
) => Promise<OverduePage>;

export interface SweepDeps {
  clock: Clock;
  firestore: () => Pick<Firestore, 'runTransaction'>;
  findOverdue: FindOverdue;
  onFailure: (companyId: string | null, error: unknown) => void;
}

/**
 * Collection group `billing`, `status == 'trialing'` and `trialEndsAt <= now`, ordered by
 * `trialEndsAt` (composite index in firestore.indexes.json). The cursor is the last document of
 * the previous page; processed companies leave the result set, so they are never seen twice.
 */
export const findOverdue: FindOverdue = async (now, cursor, limit) => {
  let query = db()
    .collectionGroup('billing')
    .where('status', '==', 'trialing')
    .where('trialEndsAt', '<=', Timestamp.fromDate(now))
    .orderBy('trialEndsAt')
    .limit(limit);
  if (cursor !== undefined) query = query.startAfter(cursor as QueryDocumentSnapshot);
  return query.get();
};

const defaultDeps: SweepDeps = {
  clock: systemClock,
  firestore: db,
  findOverdue,
  onFailure: () => undefined,
};

/** companies/{cid}/billing/subscription → cid; anything else → null. */
export function companyIdFromSubscriptionPath(path: string): CompanyId | null {
  const match = /^companies\/([^/]+)\/billing\/subscription$/.exec(path);
  const id = match?.[1];
  return id !== undefined && isCompanyId(id) ? id : null;
}

type Outcome = 'expired' | 'skipped' | 'malformed';

/**
 * Flips one company's trial (D-069). Re-reads everything inside the transaction with a fresh
 * `now`: a trial extended or suspended since the query is skipped. Exactly one audit entry and
 * one event per expiry: the status check makes a second run a no-op, and the event ID is
 * deterministic and read first. Never touches `trialEndsAt`, the plan, members or data.
 * Access never depends on this: the resolver already treats an ended trial as read-only (D-059).
 */
export async function expireTrial(companyId: CompanyId, deps: SweepDeps): Promise<Outcome> {
  return deps.firestore().runTransaction(async (tx) => {
    const subscriptionRef = jobCompanyCollection(companyId, 'billing').doc('subscription');
    const companyRef = jobCompanyDoc(companyId);
    const [subscriptionSnap, companySnap] = await Promise.all([
      tx.get(subscriptionRef),
      tx.get(companyRef),
    ]);
    const subscription = subscriptionDocSchema.safeParse(
      subscriptionSnap.exists ? subscriptionSnap.data() : undefined,
    );
    if (!subscription.success) return 'malformed';
    const sub = subscription.data;
    const now = deps.clock.now();
    if (sub.status !== 'trialing' || sub.trialEndsAt.toMillis() > now.getTime()) return 'skipped';

    const trialEndsAtMs = sub.trialEndsAt.toMillis();
    const eventRef = jobCompanyCollection(companyId, 'events').doc(
      trialExpiredEventId(trialEndsAtMs),
    );
    const eventSnap = await tx.get(eventRef);
    const stamp = Timestamp.fromDate(now);

    tx.update(subscriptionRef, {
      status: 'trial_expired',
      updatedAt: stamp,
      version: sub.version + 1,
    });
    // The hint, from the resolver itself. A company that fails its schema keeps its hint.
    if (companyDocSchema.safeParse(companySnap.exists ? companySnap.data() : undefined).success) {
      tx.update(companyRef, {
        accessMode: resolveAccessMode({ status: 'trial_expired', trialEndsAtMs }, now.getTime()),
        accessModeUpdatedAt: stamp,
      });
    }
    writeJobAudit(tx, companyId, 'system', {
      action: 'billing.trial_expired',
      summary: 'The free trial ended',
      targetType: 'company',
      targetId: companyId,
      metadata: { trialEndsAt: trialEndsAtMs },
      requestId: randomUUID(),
    });
    if (!eventSnap.exists) {
      tx.create(eventRef, {
        type: 'trial.expired',
        dedupeKey: trialExpiredEventId(trialEndsAtMs),
        payload: { companyId, trialEndsAt: trialEndsAtMs },
        createdAt: stamp,
        processing: 'pending',
      });
    }
    return 'expired';
  });
}

/**
 * The hourly sweep (D-065, D-069): pages through overdue trials and flips each in its own
 * transaction, at most `maxPerRun` per run. One company failing never stops the others.
 */
export async function sweepTrials(
  options: { pageSize?: number; maxPerRun?: number } = {},
  deps: SweepDeps = defaultDeps,
): Promise<SweepResult> {
  const pageSize = options.pageSize ?? SWEEP_PAGE_SIZE;
  const maxPerRun = options.maxPerRun ?? SWEEP_MAX_PER_RUN;
  const now = deps.clock.now();
  const result: SweepResult = {
    expired: 0,
    skipped: 0,
    malformed: 0,
    failed: 0,
    moreRemaining: false,
  };
  let cursor: Pick<QueryDocumentSnapshot, 'ref'> | undefined;
  let seen = 0;

  while (seen < maxPerRun) {
    const limit = Math.min(pageSize, maxPerRun - seen);
    const page = await deps.findOverdue(now, cursor, limit);
    for (const doc of page.docs) {
      seen += 1;
      const companyId = companyIdFromSubscriptionPath(doc.ref.path);
      if (companyId === null) {
        result.malformed += 1;
        continue;
      }
      try {
        result[await expireTrial(companyId, deps)] += 1;
      } catch (error) {
        result.failed += 1;
        deps.onFailure(companyId, error);
      }
    }
    if (page.docs.length < limit) return result;
    cursor = page.docs.at(-1);
  }
  result.moreRemaining = true;
  return result;
}
