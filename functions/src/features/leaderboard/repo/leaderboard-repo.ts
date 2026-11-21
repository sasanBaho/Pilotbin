import {
  leaderboardDocSchema,
  scoreAfterPoint,
  usageMonthKey,
  type LeaderboardDoc,
  type LeaderboardScore,
} from '@pilotbin/shared';
import { Timestamp, type DocumentReference, type Transaction } from 'firebase-admin/firestore';

import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { companyCollection } from '../../../core/repo';

/** `companies/{cid}/leaderboard/{uid}` (D-201). */
export function leaderboardRef(context: CompanyContext, uid: string): DocumentReference {
  return companyCollection(context, 'leaderboard').doc(uid);
}

/** `companies/{cid}/thanks/{uid}` (D-201). */
export function thanksRef(context: CompanyContext, uid: string): DocumentReference {
  return companyCollection(context, 'thanks').doc(uid);
}

/** The stored document as the pure logic sees it (times in milliseconds). */
export function toScore(doc: LeaderboardDoc): LeaderboardScore {
  return {
    month: doc.month,
    points: doc.points,
    lastPointAtMs: doc.lastPointAt.toMillis(),
    prev:
      doc.prevMonth === null || doc.prevLastPointAt === null
        ? null
        : {
            month: doc.prevMonth,
            points: doc.prevPoints,
            lastPointAtMs: doc.prevLastPointAt.toMillis(),
          },
  };
}

/**
 * One point for the caller in a stock transaction (D-201): reads their leaderboard document (a
 * read, so call it among the transaction's reads) and returns the writer to call among its writes.
 * Only employees score: a manager's change returns null (nothing read, nothing written). An
 * unreadable document starts again rather than refusing the stock change.
 */
export async function prepareLeaderboardPoint(
  tx: Transaction,
  context: CompanyContext,
  input: { timeZone: string; now: Timestamp },
): Promise<((tx: Transaction) => void) | null> {
  if (context.role !== 'employee') return null;
  const ref = leaderboardRef(context, context.uid);
  const snapshot = await tx.get(ref);
  let existing: LeaderboardScore | null = null;
  if (snapshot.exists) {
    const parsed = leaderboardDocSchema.safeParse(snapshot.data());
    if (parsed.success) existing = toScore(parsed.data);
  }
  const nowMs = input.now.toMillis();
  const next = scoreAfterPoint(existing, usageMonthKey(nowMs, input.timeZone), nowMs);
  const doc = leaderboardDocSchema.safeParse({
    uid: context.uid,
    name: (context.displayName ?? '').slice(0, 80),
    month: next.month,
    points: next.points,
    lastPointAt: Timestamp.fromMillis(next.lastPointAtMs),
    prevMonth: next.prev?.month ?? null,
    prevPoints: next.prev?.points ?? 0,
    prevLastPointAt: next.prev === null ? null : Timestamp.fromMillis(next.prev.lastPointAtMs),
    updatedAt: input.now,
  });
  if (!doc.success) throw new AppError('INTERNAL', 'leaderboard_invalid');
  const data = doc.data;
  return (writeTx) => {
    writeTx.set(ref, data);
  };
}
