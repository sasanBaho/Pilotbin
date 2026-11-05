import {
  IMPORT_COMMIT_STALL_MS,
  REFERENCE_KINDS,
  type ImportJobDoc,
  type ImportJobStatus,
  type QuantityMode,
} from '@pilotbin/shared';

/**
 * The commit's screens in numbers and words (D-159 §6–§8). The server decides every step; these
 * only say where it is: rows done of the rows to import, the bar by the same count, and when
 * Resume is worth offering.
 */
export function commitNumbers(job: ImportJobDoc) {
  const p = job.progress;
  const s = job.summary;
  const total = (s?.new ?? 0) + (s?.updated ?? 0);
  if (p === undefined) {
    return { done: 0, total, percent: 0, changedMeanwhile: 0, notImported: 0, references: false };
  }
  const names =
    s === undefined ? 0 : REFERENCE_KINDS.reduce((n, kind) => n + s.newReferences[kind].length, 0);
  const done = p.applied + p.skipped + p.conflicts + p.failed;
  return {
    done,
    total,
    // The bar measures what the line says, rows done of rows to import (the owner's 6b review:
    // by row documents it could sit at half while the line said "3 of 3").
    percent: total === 0 ? 0 : Math.min(100, Math.floor((done / total) * 100)),
    changedMeanwhile: p.conflicts,
    notImported: p.failed,
    // New names come first, in their own transactions (D-153): until they are made.
    references: p.nextDoc === 0 && names > 0 && (p.references ?? 0) < names,
  };
}

/**
 * A running commit with no progress for 15 minutes: Resume is offered (the server refuses it
 * before). The device's clock only decides whether the button shows.
 */
export function isStalled(job: ImportJobDoc, nowMs: number): boolean {
  if (job.status !== 'committing' || job.progressAt === undefined) return false;
  return nowMs - job.progressAt.toMillis() >= IMPORT_COMMIT_STALL_MS;
}

export type PausedReason = NonNullable<NonNullable<ImportJobDoc['progress']>['pausedReason']>;

/**
 * Why a commit paused, in plain words, and who may resume it (D-159 §7). In the past tense: the
 * person it ran as may be a manager again by now. `viewerIsCommitter`: "you" (the 6b review).
 */
export function pausedText(
  reason: PausedReason,
  committerName: string | undefined,
  viewerIsCommitter: boolean,
): string {
  switch (reason) {
    case 'read_only':
      return 'Paused because this company can’t make changes right now. Resume once it can.';
    case 'committer':
      return viewerIsCommitter
        ? 'Paused because you stopped being a manager while it ran. Resume to continue.'
        : `Paused because ${committerName ?? 'the person importing'} stopped being a manager while it ran. Any manager can resume it.`;
    case 'retries':
      return 'Paused after repeated errors on our side. Resume to try again.';
  }
}

const n = (value: number) => value.toLocaleString('en-US');
const items = (count: number) => `${n(count)} ${count === 1 ? 'item' : 'items'}`;

/**
 * The confirm sheet's stock line (§7; the owner's staging test): the existing items whose stock
 * actually changes (`summary.quantityChanges`), with the mode in its own words.
 */
export function quantityLine(mode: QuantityMode, changes: number): string {
  if (mode === 'ignore' || changes === 0) {
    return 'Stock quantities won’t change for items you already have.';
  }
  return mode === 'set'
    ? `Stock quantities will change for ${items(changes)}: the file’s numbers replace them.`
    : `Stock quantities will change for ${items(changes)}: the file’s numbers are added to them.`;
}

/** What new items start with: the file's quantity, or 0 when quantities aren't read. */
export function newItemsLine(mode: QuantityMode, newItems: number): string | null {
  if (newItems === 0) return null;
  return mode === 'ignore' ? 'New items start at 0.' : 'New items start with the file’s quantity.';
}

export function resultHeading(status: ImportJobStatus): string {
  if (status === 'completed') return 'Import finished';
  if (status === 'completed_with_errors') return 'Import finished with problems';
  return 'Import stopped';
}

/**
 * Whether the progress line should be announced again: at once when it reaches a new quarter,
 * otherwise at most every 10 seconds, so a screen reader isn't flooded (D-159 §7).
 */
export function announcementDue(
  last: { percent: number; at: number } | null,
  next: { percent: number; at: number },
): boolean {
  if (last === null) return true;
  if (Math.floor(next.percent / 25) > Math.floor(last.percent / 25)) return true;
  return next.at - last.at >= 10_000;
}

/**
 * The shortage summary (§8): "4 items are now low, 1 is out", "1 item is now low", "2 items are
 * out"; empty when the import left nothing low or out.
 */
export function shortageText(low: number, out: number): string {
  const lowText = low === 1 ? '1 item is now low' : `${n(low)} items are now low`;
  if (out === 0) return low === 0 ? '' : lowText;
  if (low === 0) return out === 1 ? '1 item is out' : `${n(out)} items are out`;
  return `${lowText}, ${n(out)} ${out === 1 ? 'is' : 'are'} out`;
}
