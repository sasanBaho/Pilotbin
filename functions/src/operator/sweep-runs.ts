/**
 * How the trials cloud check observes sweepTrials runs (D-069, runbook §11): through the one log
 * line each run writes (`logJobRun`), read with Cloud Logging's `entries:list`. Pure, so the
 * PASS/FAIL rules can be tested without the cloud.
 *
 * Cloud Logging allows 60 `entries:list` requests per minute per project, shared with every
 * other reader of the project's logs, and cannot be raised. So polling is slow (≥ 10 s), and a
 * 429 or 5xx is a reason to back off and ask again, never a verdict about the sweep.
 */

export interface SweepRunLog {
  /** Sortable time key: epoch ms (15 digits) then nanoseconds within the ms (6 digits). */
  key: string;
  expired: number;
  failed: number;
}

const TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/;

/** RFC 3339 (UTC, up to nanoseconds) → a key that sorts by time; null if not that shape. */
export function timeKey(timestamp: string): string | null {
  const match = TIMESTAMP.exec(timestamp);
  if (match === null) return null;
  const seconds = Date.parse(`${match[1] ?? ''}Z`);
  if (Number.isNaN(seconds)) return null;
  const fraction = (match[2] ?? '').padEnd(9, '0');
  const ms = seconds + Number(fraction.slice(0, 3));
  return `${String(ms).padStart(15, '0')}${fraction.slice(3)}`;
}

/** The key of an epoch-ms instant (e.g. the Firestore time the trial was ended). */
export const keyOfMs = (ms: number) => `${String(ms).padStart(15, '0')}000000`;

const count = (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;

/**
 * The sweepTrials run lines among `entries:list` results, oldest first. Anything that is not
 * exactly such a line (another job, a failure line, odd fields) is ignored.
 */
export function parseRunLogs(entries: unknown): SweepRunLog[] {
  if (!Array.isArray(entries)) return [];
  const runs: SweepRunLog[] = [];
  for (const entry of entries) {
    const e = entry as { timestamp?: unknown; jsonPayload?: Record<string, unknown> } | null;
    if (typeof e?.timestamp !== 'string' || e.jsonPayload?.['job'] !== 'sweepTrials') continue;
    const key = timeKey(e.timestamp);
    const expired = count(e.jsonPayload['expired']);
    const failed = count(e.jsonPayload['failed']);
    if (key === null || expired === null || failed === null) continue;
    runs.push({ key, expired, failed });
  }
  return runs.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/**
 * The run that ended the trial: the earliest line logged at or after the moment it was ended
 * that reports at least one expiry. A run logs only when it finishes, after its transactions,
 * so the run that did it logs at or after that moment.
 */
export function endingRun(runs: SweepRunLog[], endedAtMs: number): SweepRunLog | undefined {
  const from = keyOfMs(endedAtMs);
  return runs.find((run) => run.key >= from && run.expired >= 1);
}

/** A later run that ended nothing and failed nothing: the evidence for "changes nothing". */
export function quietRunAfter(runs: SweepRunLog[], after: SweepRunLog): SweepRunLog | undefined {
  return runs.find((run) => run.key > after.key && run.expired === 0 && run.failed === 0);
}

/** Statuses that mean "ask again later": quota, and Google's transient server errors. */
export function isTransient(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

export const MIN_POLL_MS = 10_000;
export const MAX_POLL_MS = 60_000;

export type Observation =
  | { kind: 'found'; run: SweepRunLog }
  /** Deadline passed; `throttled` when the last answer was still a transient error. */
  | { kind: 'timeout'; throttled: boolean }
  /** A non-transient error (e.g. 403): a setup problem, reported by its status. */
  | { kind: 'error'; status: number };

export interface ObserveDeps {
  /** One `entries:list` call for this job's run lines (the caller fixes the time range). */
  list: () => Promise<{ status: number; entries: unknown }>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

/**
 * Polls until `pick` finds a run, the deadline passes, or a non-transient error. Waits
 * MIN_POLL_MS between reads and doubles the wait (up to MAX_POLL_MS) after a transient error.
 * `onIdle` runs after each read that found nothing (the check uses it to trigger a run).
 */
export async function observe(
  deps: ObserveDeps,
  pick: (runs: SweepRunLog[]) => SweepRunLog | undefined,
  deadlineMs: number,
  onIdle: (runs: SweepRunLog[]) => Promise<void> = () => Promise.resolve(),
): Promise<Observation> {
  let wait = MIN_POLL_MS;
  for (;;) {
    const res = await deps.list();
    const throttled = isTransient(res.status);
    if (res.status === 200) {
      wait = MIN_POLL_MS;
      const runs = parseRunLogs(res.entries);
      const run = pick(runs);
      if (run !== undefined) return { kind: 'found', run };
      await onIdle(runs);
    } else if (throttled) {
      wait = Math.min(wait * 2, MAX_POLL_MS);
    } else {
      return { kind: 'error', status: res.status };
    }
    if (deps.now() + wait > deadlineMs) return { kind: 'timeout', throttled };
    await deps.sleep(wait);
  }
}
