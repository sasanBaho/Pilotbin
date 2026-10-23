import { keyOfMs, timeKey } from './sweep-runs';

/**
 * How the items cloud check observes one integrityCheck run (D-092, runbook §13.5): through the
 * job's log lines, read with Cloud Logging's `entries:list` (the same quota rules as
 * sweep-runs.ts). A run writes its ERROR mismatch lines first and its INFO run line last. Pure,
 * so the PASS/FAIL rules can be tested without the cloud.
 */

export interface IntegrityRunLog {
  key: string;
  failed: number;
  mismatchesConfirmed: number;
}

export interface IntegrityMismatchLog {
  key: string;
  companyId: string;
  itemId: string;
}

export interface IntegrityLogs {
  runs: IntegrityRunLog[];
  mismatches: IntegrityMismatchLog[];
}

const count = (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;

const byKey = (a: { key: string }, b: { key: string }) =>
  a.key < b.key ? -1 : a.key > b.key ? 1 : 0;

/**
 * The run lines (INFO) and mismatch lines (ERROR) among `entries:list` results, oldest first.
 * Anything else (another job, a per-company failure WARN, odd fields) is ignored.
 */
export function parseIntegrityLogs(entries: unknown): IntegrityLogs {
  const logs: IntegrityLogs = { runs: [], mismatches: [] };
  if (!Array.isArray(entries)) return logs;
  for (const entry of entries) {
    const e = entry as {
      timestamp?: unknown;
      severity?: unknown;
      jsonPayload?: Record<string, unknown>;
    } | null;
    if (typeof e?.timestamp !== 'string' || e.jsonPayload?.['job'] !== 'integrityCheck') continue;
    const key = timeKey(e.timestamp);
    if (key === null) continue;
    const p = e.jsonPayload;
    if (e.severity === 'INFO') {
      const failed = count(p['failed']);
      const mismatchesConfirmed = count(p['mismatchesConfirmed']);
      if (failed === null || mismatchesConfirmed === null) continue;
      logs.runs.push({ key, failed, mismatchesConfirmed });
    } else if (e.severity === 'ERROR') {
      const { companyId, itemId } = p;
      if (typeof companyId !== 'string' || typeof itemId !== 'string') continue;
      logs.mismatches.push({ key, companyId, itemId });
    }
  }
  logs.runs.sort(byKey);
  logs.mismatches.sort(byKey);
  return logs;
}

export type IntegrityVerdict =
  | { kind: 'pass' }
  /** No finished run yet that reported the drift: read again (until the deadline). */
  | { kind: 'wait' }
  | { kind: 'failed'; failed: number }
  /** A mismatch in the check's company other than the item it drifted on purpose. */
  | { kind: 'false-mismatch' };

/**
 * The check passes on the first run logged at or after `sinceMs` (when the drift was written)
 * that failed no company, reported the drifted item, and reported nothing else in the check's
 * company: every other item there was changed only through the callables. Runs that ended
 * without the drift line (one that started before the drift, or lines still arriving) are
 * waited past, not failed.
 */
export function integrityVerdict(
  logs: IntegrityLogs,
  sinceMs: number,
  companyId: string,
  driftItemId: string,
): IntegrityVerdict {
  const from = keyOfMs(sinceMs);
  for (const run of logs.runs) {
    if (run.key < from) continue;
    if (run.failed > 0) return { kind: 'failed', failed: run.failed };
    const ours = logs.mismatches.filter(
      (m) => m.companyId === companyId && m.key >= from && m.key <= run.key,
    );
    if (ours.some((m) => m.itemId !== driftItemId)) return { kind: 'false-mismatch' };
    if (ours.length > 0) return { kind: 'pass' };
  }
  return { kind: 'wait' };
}
