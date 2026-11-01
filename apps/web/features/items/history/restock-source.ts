import {
  purchaseRequestDocSchema,
  purchaseRequestHistoryDocSchema,
  type HistoryFilter,
  type PurchaseRequestHistoryDoc,
} from '@pilotbin/shared';
import {
  collection,
  documentId,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  Timestamp,
  where,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';

import { HISTORY_PAGE_SIZE, type FetchSource, type HistoryEntry } from './history-pager';

/**
 * The restock steps in an item's History (D-137), for every member: the item's low-stock reports
 * newest first (one composite index, `purchaseRequests (itemId ↑, createdAt ↓)`), and each
 * report's steps (`history`, read whole: at most 52, in write order by ID). Reports are read a
 * few at a time, and their steps only until a page of 25 matching steps is filled.
 *
 * Time order holds because an item has at most one open report at a time (D-125): a report's
 * steps all come after the previous report closed. The report document holds its note, as on the
 * Restock card; it is never read into an entry or shown, and the steps never hold one.
 */
export const RESTOCK_REPORTS_BATCH = 5;

export type RestockStepEntry = HistoryEntry & {
  kind: 'restock';
  step: PurchaseRequestHistoryDoc;
  /** The report's unit and decimals, to write its quantities. */
  unit: string;
  precision: number;
};

type Snapshot = QueryDocumentSnapshot;

/** The item's reports, newest first, created before the range's end when there is one. */
export function restockReportsQuery(
  db: Firestore,
  companyId: string,
  itemId: string,
  before: number | null,
  after: Snapshot | null = null,
) {
  return query(
    collection(db, 'companies', companyId, 'purchaseRequests'),
    where('itemId', '==', itemId),
    ...(before === null ? [] : [where('createdAt', '<', Timestamp.fromMillis(before))]),
    orderBy('createdAt', 'desc'),
    orderBy(documentId(), 'desc'),
    ...(after === null ? [] : [startAfter(after)]),
    limit(RESTOCK_REPORTS_BATCH),
  );
}

/** One report's steps, all of them (at most 52). */
export function restockStepsQuery(db: Firestore, companyId: string, reportId: string) {
  return collection(db, 'companies', companyId, 'purchaseRequests', reportId, 'history');
}

/**
 * Which of one report's steps a filter shows, newest first (pure). "Only mine" and the dates are
 * applied to this report's steps (at most 52); the reports themselves are narrowed by the query.
 * Under All, a delivery with a quantity is left out: its stock movement already says it (D-137).
 */
export function stepsShown(
  reportId: string,
  report: { unit: string; precision: number },
  steps: ReadonlyArray<{ id: string; step: PurchaseRequestHistoryDoc }>,
  filter: Pick<HistoryFilter, 'chip' | 'mine' | 'range'>,
): RestockStepEntry[] {
  return [...steps]
    .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .filter(({ step }) => {
      const at = step.at.toMillis();
      if (filter.mine !== null && step.actorUid !== filter.mine) return false;
      if (filter.range !== null && (at < filter.range.from || at >= filter.range.to)) return false;
      const delivery =
        (step.type === 'received_partial' || step.type === 'received_complete') &&
        (step.quantity ?? 0) > 0;
      return !(filter.chip === 'all' && delivery);
    })
    .map(({ id, step }) => ({
      key: `restock:${reportId}:${id}`,
      kind: 'restock' as const,
      id: `${reportId}/${id}`,
      at: step.at.toMillis(),
      step,
      unit: report.unit,
      precision: report.precision,
    }));
}

/** A History source over the item's reports and their steps, for createHistoryPager. */
export function restockSource(
  db: Firestore,
  companyId: string,
  itemId: string,
  filter: Pick<HistoryFilter, 'chip' | 'mine' | 'range'>,
): FetchSource<RestockStepEntry, Snapshot> {
  let pending: Array<{ id: string; unit: string; precision: number }> = [];
  let after: Snapshot | null = null;
  let reportsDone = false;
  let stopped = false;

  /** Reads the next few reports into `pending`; how many it found. */
  const nextReports = async (): Promise<number> => {
    const snapshot = await getDocs(
      restockReportsQuery(db, companyId, itemId, filter.range?.to ?? null, after),
    );
    after = snapshot.docs.at(-1) ?? after;
    reportsDone = snapshot.docs.length < RESTOCK_REPORTS_BATCH;
    pending = snapshot.docs.flatMap((d) => {
      const parsed = purchaseRequestDocSchema.safeParse(d.data());
      // Only what the steps need: never the note.
      return parsed.success
        ? [{ id: d.id, unit: parsed.data.unit, precision: parsed.data.precision }]
        : [];
    });
    return pending.length;
  };

  return async (cursor) => {
    if (cursor === null) {
      pending = [];
      after = null;
      reportsDone = false;
      stopped = false;
    }
    const entries: RestockStepEntry[] = [];
    while (entries.length < HISTORY_PAGE_SIZE && !stopped) {
      if (pending.length === 0) {
        if (reportsDone) break;
        if ((await nextReports()) === 0) break;
      }
      const report = pending.shift();
      if (report === undefined) break;
      const snapshot = await getDocs(restockStepsQuery(db, companyId, report.id));
      const steps = snapshot.docs.flatMap((d) => {
        const parsed = purchaseRequestHistoryDocSchema.safeParse(d.data());
        return parsed.success ? [{ id: d.id, step: parsed.data }] : [];
      });
      // Older reports ended before this one began (D-125): once this one is wholly before the
      // range, nothing older can be in it.
      const newest = Math.max(...steps.map((s) => s.step.at.toMillis()));
      if (filter.range !== null && steps.length > 0 && newest < filter.range.from) {
        stopped = true;
        break;
      }
      entries.push(...stepsShown(report.id, report, steps, filter));
    }
    const more = !stopped && (pending.length > 0 || !reportsDone);
    return { entries, cursor: more ? after : null };
  };
}
