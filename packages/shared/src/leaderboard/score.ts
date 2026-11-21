import { addMonths } from '../time/zoned';

/**
 * The monthly leaderboard (D-201): every stock change an employee saves (Update, a count, a
 * Confirm, or receiving a delivery) is one point. Points belong to a month of the company's time
 * zone and start again at 0 each month; only the month before is kept, for its leader.
 *
 * One document per employee (`leaderboard/{uid}`), written whole by the stock transaction that
 * scores, from `scoreAfterPoint`; the board and the leader are read from these documents alone.
 */

/** The board shows this many people. */
export const LEADERBOARD_SIZE = 10;

/** A month's figures: the points and when the last of them was scored. */
export interface MonthScore {
  month: string;
  points: number;
  lastPointAtMs: number;
}

/** A person's document, as the pure logic sees it (times as milliseconds). */
export interface LeaderboardScore extends MonthScore {
  /** The month before `month`, kept only while it is the month just before. */
  prev: MonthScore | null;
}

/** "2026-11" → "2026-10". */
export function previousMonth(month: string): string {
  return addMonths(`${month}-01`, -1).slice(0, 7);
}

/**
 * The person's document after one more point in `month` at `atMs`:
 * - the same month: one more point;
 * - the month after theirs: theirs becomes `prev` and the new month starts at 1;
 * - later than that: a fresh month at 1 (nothing older is kept).
 */
export function scoreAfterPoint(
  existing: LeaderboardScore | null,
  month: string,
  atMs: number,
): LeaderboardScore {
  if (existing !== null && existing.month === month) {
    return { ...existing, points: existing.points + 1, lastPointAtMs: atMs };
  }
  const prev =
    existing !== null && existing.month === previousMonth(month)
      ? { month: existing.month, points: existing.points, lastPointAtMs: existing.lastPointAtMs }
      : null;
  return { month, points: 1, lastPointAtMs: atMs, prev };
}

/** One row of a board. */
export interface BoardEntry {
  uid: string;
  name: string;
  points: number;
  lastPointAtMs: number;
}

/**
 * The board's order: more points first; on a tie, whoever reached that score first (their last
 * point is earlier); then the uid, so the order is always the same.
 */
export function compareBoardEntries(a: BoardEntry, b: BoardEntry): number {
  if (a.points !== b.points) return b.points - a.points;
  if (a.lastPointAtMs !== b.lastPointAtMs) return a.lastPointAtMs - b.lastPointAtMs;
  return a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0;
}

/** A person's figures for `month`, from their document (its current month or `prev`). */
export function scoreFor(doc: LeaderboardScore, month: string): MonthScore | null {
  if (doc.month === month) return doc;
  if (doc.prev?.month === month) return doc.prev;
  return null;
}

/** The leader among the candidates (each person once), or null when nobody scored. */
export function pickLeader(candidates: readonly BoardEntry[]): BoardEntry | null {
  const scored = candidates.filter((c) => c.points > 0);
  if (scored.length === 0) return null;
  return [...scored].sort(compareBoardEntries)[0] ?? null;
}
