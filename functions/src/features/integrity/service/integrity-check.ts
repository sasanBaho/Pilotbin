import type { CompanyId } from '@pilotbin/shared';

import { rangeForRun, type IdRange } from './rotation';

/**
 * integrityCheck (Phase 4 task 4, D-092; twice a day since D-175): report-only. For each company
 * it reads the items updated in the last 25 hours plus this run's rotating seventh of all items
 * (archived included in both), and compares each item's quantity with the server-side sum of its
 * movements' deltas. A mismatch is read again about a minute later, in the same run, so a change
 * landing between the two reads is not reported; only a mismatch that is still there is logged,
 * with IDs only, at most MISMATCH_LOG_CAP lines a run. Nothing is repaired.
 *
 * The 25-hour window is kept at two runs a day, so one missed run loses no changed item.
 */
export const CHANGED_WINDOW_MS = 25 * 60 * 60 * 1000;
export const RECHECK_DELAY_MS = 60_000;
/**
 * The most mismatch lines one run logs (D-175). Real drift is rare and item by item; hundreds at
 * once mean one systemic cause (a broken write path, a console import), which 50 examples are
 * plenty to diagnose. Past the cap, one line says how many more were found, so a bad day can't
 * flood the logs, and the drift alert (one email an hour) has the same thing to say either way.
 */
export const MISMATCH_LOG_CAP = 50;

export interface CheckedItem {
  id: string;
  quantity: number;
  precision: number;
}

/** The reads the check makes; Firestore in production, a fake in unit tests. */
export interface IntegrityStore {
  companies(): Promise<CompanyId[]>;
  /** Items with updatedAt at or after `since`, any status. */
  changedItems(companyId: CompanyId, since: Date): Promise<CheckedItem[]>;
  /** Items whose ID falls in `range`, any status. */
  itemsInRange(companyId: CompanyId, range: IdRange): Promise<CheckedItem[]>;
  item(companyId: CompanyId, itemId: string): Promise<CheckedItem | null>;
  /** The sum of the item's movements' deltas (0 when it has none). */
  movementSum(companyId: CompanyId, itemId: string): Promise<number>;
}

export interface IntegrityDeps {
  store: IntegrityStore;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  /** A confirmed mismatch, up to MISMATCH_LOG_CAP a run: company and item IDs only. */
  onMismatch: (companyId: CompanyId, itemId: string) => void;
  /** Confirmed mismatches past the cap, once at the end of the run, when there are any. */
  onMismatchesOverCap: (notLogged: number) => void;
  onFailure: (companyId: CompanyId, error: unknown) => void;
  recheckDelayMs?: number;
}

export interface IntegrityResult {
  companies: number;
  itemsChecked: number;
  /** Mismatches on the first read. */
  mismatchesFound: number;
  /** Still mismatched a minute later. */
  mismatchesConfirmed: number;
  /** Confirmed mismatches past the cap: counted, not logged one by one. */
  mismatchesNotLogged: number;
  /** This run's rotation range (0–6). */
  rotation: number;
  failed: number;
}

/**
 * Equal within half a step of the item's precision: the movements' deltas all fit the
 * precision, so a real difference is at least one step; anything smaller is float noise.
 */
export function quantityMatches(quantity: number, sum: number, precision: number): boolean {
  const halfStep = 0.5 * 10 ** -precision;
  return Math.abs(quantity - sum) < halfStep;
}

export async function runIntegrityCheck(deps: IntegrityDeps): Promise<IntegrityResult> {
  const now = deps.now();
  const { index, range } = rangeForRun(now.getTime());
  const result: IntegrityResult = {
    companies: 0,
    itemsChecked: 0,
    mismatchesFound: 0,
    mismatchesConfirmed: 0,
    mismatchesNotLogged: 0,
    rotation: index,
    failed: 0,
  };
  const suspects: Array<{ companyId: CompanyId; itemId: string }> = [];

  for (const companyId of await deps.store.companies()) {
    result.companies += 1;
    try {
      const [changed, rotated] = await Promise.all([
        deps.store.changedItems(companyId, new Date(now.getTime() - CHANGED_WINDOW_MS)),
        deps.store.itemsInRange(companyId, range),
      ]);
      // An item in both sets is checked once.
      const items = new Map([...changed, ...rotated].map((item) => [item.id, item]));
      for (const item of items.values()) {
        result.itemsChecked += 1;
        const sum = await deps.store.movementSum(companyId, item.id);
        if (!quantityMatches(item.quantity, sum, item.precision)) {
          result.mismatchesFound += 1;
          suspects.push({ companyId, itemId: item.id });
        }
      }
    } catch (error) {
      result.failed += 1;
      deps.onFailure(companyId, error);
    }
  }

  if (suspects.length > 0) {
    await deps.sleep(deps.recheckDelayMs ?? RECHECK_DELAY_MS);
    for (const { companyId, itemId } of suspects) {
      try {
        const item = await deps.store.item(companyId, itemId);
        if (item === null) continue; // gone meanwhile: nothing to compare
        const sum = await deps.store.movementSum(companyId, itemId);
        if (!quantityMatches(item.quantity, sum, item.precision)) {
          result.mismatchesConfirmed += 1;
          if (result.mismatchesConfirmed <= MISMATCH_LOG_CAP) deps.onMismatch(companyId, itemId);
          else result.mismatchesNotLogged += 1;
        }
      } catch (error) {
        result.failed += 1;
        deps.onFailure(companyId, error);
      }
    }
    if (result.mismatchesNotLogged > 0) deps.onMismatchesOverCap(result.mismatchesNotLogged);
  }
  return result;
}

/**
 * One scheduled run (D-175): the check, then exactly one heartbeat with its counts. A run that
 * throws (the company list can't be read, the function is stopped) never reaches the heartbeat,
 * which is what the missed-run alert notices.
 */
export async function runIntegrityJob(
  deps: IntegrityDeps & { onCompleted: (result: IntegrityResult) => void },
): Promise<IntegrityResult> {
  const result = await runIntegrityCheck(deps);
  deps.onCompleted(result);
  return result;
}
