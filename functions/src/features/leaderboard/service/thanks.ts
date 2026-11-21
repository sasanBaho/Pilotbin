import {
  leaderboardDocSchema,
  memberDocSchema,
  pickLeader,
  previousMonth,
  scoreFor,
  systemClock,
  thanksDocSchema,
  usageMonthKey,
  type BoardEntry,
  type Clock,
  type DismissThanksResult,
  type SendThanksResult,
  type sendThanksInputSchema,
} from '@pilotbin/shared';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { writeAudit } from '../../../core/audit';
import { reverifyAccessInTransaction, type CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { companyCollection } from '../../../core/repo';
import { readCompanyInTransaction } from '../../items/service/usage-costs';
import { memberRef } from '../../members/repo/members-repo';
import { thanksRef, toScore } from '../repo/leaderboard-repo';

type SendInput = z.output<typeof sendThanksInputSchema>;

export interface ThanksDeps {
  clock: Clock;
  writeAudit: typeof writeAudit;
}

const defaultDeps: ThanksDeps = { clock: systemClock, writeAudit };

/**
 * A month's leader, from the two places a month's points can be (D-201): the documents whose
 * current month it is, and those that moved on and keep it as `prev`. The same two queries as
 * the dashboard's, each the top one by points, then by whoever reached them first, then the uid.
 */
export async function readMonthLeader(
  tx: Transaction,
  context: CompanyContext,
  month: string,
): Promise<BoardEntry | null> {
  const board = companyCollection(context, 'leaderboard');
  const current = await tx.get(
    board
      .where('month', '==', month)
      .orderBy('points', 'desc')
      .orderBy('lastPointAt', 'asc')
      .limit(1),
  );
  const moved = await tx.get(
    board
      .where('prevMonth', '==', month)
      .orderBy('prevPoints', 'desc')
      .orderBy('prevLastPointAt', 'asc')
      .limit(1),
  );
  const candidates = [...current.docs, ...moved.docs].flatMap((d) => {
    const parsed = leaderboardDocSchema.safeParse(d.data());
    if (!parsed.success) return [];
    const score = scoreFor(toScore(parsed.data), month);
    return score === null
      ? []
      : [
          {
            uid: parsed.data.uid,
            name: parsed.data.name,
            points: score.points,
            lastPointAtMs: score.lastPointAtMs,
          },
        ];
  });
  return pickLeader(candidates);
}

/**
 * sendThanks (D-201): a manager thanks last month's leader. In one transaction: the leader is
 * worked out again and must be `toUid`, still an active employee (NOT_MONTHLY_LEADER otherwise);
 * once per company and month (a second one, by anyone, is `sent: false` and writes nothing).
 * The thank-you goes to `thanks/{toUid}`, replacing the person's earlier one. The audit entry has
 * the month and points, never the message (the note's rule, D-086).
 */
export async function sendThanks(
  context: CompanyContext,
  input: SendInput,
  deps: ThanksDeps = defaultDeps,
): Promise<SendThanksResult> {
  return db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'write', deps.clock);
    const company = await readCompanyInTransaction(tx, context);
    const nowMs = deps.clock.now().getTime();
    const month = previousMonth(usageMonthKey(nowMs, company.timezone));

    const already = await tx.get(
      companyCollection(context, 'thanks').where('month', '==', month).limit(1),
    );
    if (!already.empty) return { sent: false };

    const leader = await readMonthLeader(tx, context, month);
    if (leader === null || leader.uid !== input.toUid) throw new AppError('NOT_MONTHLY_LEADER');
    const memberSnap = await tx.get(memberRef(context, leader.uid));
    const member = memberDocSchema.safeParse(memberSnap.data());
    if (!member.success || member.data.status !== 'active' || member.data.role !== 'employee') {
      throw new AppError('NOT_MONTHLY_LEADER');
    }

    const now = Timestamp.fromMillis(nowMs);
    const doc = thanksDocSchema.parse({
      toUid: leader.uid,
      toName: (member.data.displayName || leader.name).slice(0, 80),
      month,
      points: leader.points,
      fromUid: context.uid,
      fromName: (context.displayName ?? '').slice(0, 80),
      message: input.message,
      reward: input.reward ?? null,
      sentAt: now,
      dismissedAt: null,
    });
    tx.set(thanksRef(context, leader.uid), doc);
    deps.writeAudit(
      tx,
      context,
      {
        action: 'leaderboard.thanked',
        summary: `Thanked the leader of ${month}`,
        targetType: 'member',
        targetId: leader.uid,
        metadata: { month, points: leader.points, reward: doc.reward !== null },
        requestId: input.requestId,
      },
      { at: now },
    );
    return { sent: true };
  });
}

/**
 * dismissThanks (D-201): the person thanked closes the card on their Home. Only their own
 * thank-you (the path is the caller's uid); already closed or none: `changed: false`.
 */
export async function dismissThanks(
  context: CompanyContext,
  deps: Pick<ThanksDeps, 'clock'> = defaultDeps,
): Promise<DismissThanksResult> {
  return db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'write', deps.clock);
    const ref = thanksRef(context, context.uid);
    const snap = await tx.get(ref);
    const parsed = thanksDocSchema.safeParse(snap.data());
    if (!parsed.success || parsed.data.dismissedAt !== null) return { changed: false };
    tx.update(ref, { dismissedAt: Timestamp.fromDate(deps.clock.now()) });
    return { changed: true };
  });
}
