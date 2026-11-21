import {
  LEADERBOARD_SIZE,
  compareBoardEntries,
  leaderboardDocSchema,
  pickLeader,
  scoreFor,
  thanksDocSchema,
  type BoardEntry,
  type CompanyId,
  type LeaderboardDoc,
  type ThanksDoc,
} from '@pilotbin/shared';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  where,
  type Firestore,
} from 'firebase/firestore';

import { getDb } from '../../../lib/firebase/client';

/**
 * The monthly leaderboard's reads (D-201; DATABASE_SCHEMA §7.1). Every member: the board (10 at
 * most) and last month's leader (two lists of one: the documents still in that month, and those
 * that moved on and keep it as `prev`). An employee adds their own document (a list of one, for
 * their points when they're not on the board) and their own thank-you (one document read). A
 * manager adds one list of one: has last month's leader been thanked?
 */
const board = (db: Firestore, companyId: CompanyId) =>
  collection(db, 'companies', companyId, 'leaderboard');

export function boardQuery(db: Firestore, companyId: CompanyId, month: string) {
  return query(
    board(db, companyId),
    where('month', '==', month),
    orderBy('points', 'desc'),
    orderBy('lastPointAt', 'asc'),
    limit(LEADERBOARD_SIZE),
  );
}

export function leaderStillInMonthQuery(db: Firestore, companyId: CompanyId, month: string) {
  return query(
    board(db, companyId),
    where('month', '==', month),
    orderBy('points', 'desc'),
    orderBy('lastPointAt', 'asc'),
    limit(1),
  );
}

export function leaderMovedOnQuery(db: Firestore, companyId: CompanyId, month: string) {
  return query(
    board(db, companyId),
    where('prevMonth', '==', month),
    orderBy('prevPoints', 'desc'),
    orderBy('prevLastPointAt', 'asc'),
    limit(1),
  );
}

export function ownScoreQuery(db: Firestore, companyId: CompanyId, uid: string) {
  return query(board(db, companyId), where('uid', '==', uid), limit(1));
}

export function monthThanksQuery(db: Firestore, companyId: CompanyId, month: string) {
  return query(
    collection(db, 'companies', companyId, 'thanks'),
    where('month', '==', month),
    limit(1),
  );
}

function parsed(docs: ReadonlyArray<{ data: () => unknown }>): LeaderboardDoc[] {
  return docs.flatMap((d) => {
    const result = leaderboardDocSchema.safeParse(d.data());
    return result.success ? [result.data] : [];
  });
}

/** A document's row for `month`, or null when it holds nothing for that month. */
function entryFor(d: LeaderboardDoc, month: string): BoardEntry | null {
  const score = scoreFor(
    {
      month: d.month,
      points: d.points,
      lastPointAtMs: d.lastPointAt.toMillis(),
      prev:
        d.prevMonth === null || d.prevLastPointAt === null
          ? null
          : {
              month: d.prevMonth,
              points: d.prevPoints,
              lastPointAtMs: d.prevLastPointAt.toMillis(),
            },
    },
    month,
  );
  return score === null
    ? null
    : { uid: d.uid, name: d.name, points: score.points, lastPointAtMs: score.lastPointAtMs };
}

export interface Board {
  month: string;
  entries: BoardEntry[];
  /** Last month's leader, or null when nobody scored then. */
  lastLeader: BoardEntry | null;
  /** The employee's own points this month (null: a manager, or none yet). */
  mine: number | null;
}

async function loadBoard(
  companyId: CompanyId,
  month: string,
  lastMonth: string,
  employeeUid: string | null,
): Promise<Board> {
  const db = getDb();
  const [top, still, moved, own] = await Promise.all([
    getDocs(boardQuery(db, companyId, month)),
    getDocs(leaderStillInMonthQuery(db, companyId, lastMonth)),
    getDocs(leaderMovedOnQuery(db, companyId, lastMonth)),
    employeeUid === null ? null : getDocs(ownScoreQuery(db, companyId, employeeUid)),
  ]);
  const entries = parsed(top.docs)
    .flatMap((d) => entryFor(d, month) ?? [])
    .sort(compareBoardEntries);
  const lastLeader = pickLeader(
    parsed([...still.docs, ...moved.docs]).flatMap((d) => entryFor(d, lastMonth) ?? []),
  );
  const ownDoc = own === null ? undefined : parsed(own.docs)[0];
  const mine = ownDoc === undefined ? null : (entryFor(ownDoc, month)?.points ?? null);
  return { month, entries, lastLeader, mine };
}

/** Has anyone thanked `month`'s leader yet (managers). */
async function monthThanked(companyId: CompanyId, month: string): Promise<boolean> {
  const snapshot = await getDocs(monthThanksQuery(getDb(), companyId, month));
  return !snapshot.empty;
}

/** The employee's own thank-you for `month`, while they haven't closed it. */
async function ownThanks(
  companyId: CompanyId,
  uid: string,
  month: string,
): Promise<ThanksDoc | null> {
  const snapshot = await getDoc(doc(getDb(), 'companies', companyId, 'thanks', uid));
  if (!snapshot.exists()) return null;
  const result = thanksDocSchema.safeParse(snapshot.data());
  if (!result.success) return null;
  return result.data.month === month && result.data.dismissedAt === null ? result.data : null;
}

/** The leaderboard's reads (component tests replace this module, or Firestore under it). */
export const leaderboardApi = { loadBoard, monthThanked, ownThanks };
