import type { QueryOutcome } from './firestore-rest';

/**
 * cloud-check-items' History line (D-100), as a pure verdict over every filter shape's outcome:
 * the manager runs each shape, the employee runs the movement shapes, and the employee is refused
 * (403) every audit shape. A missing or building index is named first.
 */
export interface HistoryRun {
  asEmployee: boolean;
  source: 'audit' | 'movements';
  outcome: QueryOutcome;
}

export type HistoryVerdict =
  true | { label: 'index-building' | 'index-missing' | 'reads-allowed' } | { httpStatus: number };

export function historyVerdict(runs: readonly HistoryRun[]): HistoryVerdict {
  for (const kind of ['index-building', 'index-missing'] as const) {
    if (runs.some((r) => r.outcome.kind === kind)) return { label: kind };
  }
  for (const run of runs) {
    const refusedExpected = run.asEmployee && run.source === 'audit';
    if (refusedExpected) {
      if (run.outcome.kind === 'ok') return { label: 'reads-allowed' };
      if (run.outcome.kind === 'refused' && run.outcome.status !== 403) {
        return { httpStatus: run.outcome.status };
      }
    } else if (run.outcome.kind === 'refused') {
      return { httpStatus: run.outcome.status };
    }
  }
  return true;
}
