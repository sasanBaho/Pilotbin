import { describe, expect, it, vi } from 'vitest';

import {
  endingRun,
  isTransient,
  keyOfMs,
  MAX_POLL_MS,
  MIN_POLL_MS,
  observe,
  parseRunLogs,
  quietRunAfter,
  timeKey,
  type ObserveDeps,
} from './sweep-runs';

/**
 * The trials cloud check's PASS/FAIL rules for "a second sweepTrials run changes nothing"
 * (D-069, runbook §11), without the cloud.
 */
const line = (timestamp: string, expired: number, failed = 0, job = 'sweepTrials') => ({
  timestamp,
  insertId: timestamp,
  jsonPayload: { job, expired, skipped: 0, malformed: 0, failed, moreRemaining: false },
});
const ms = (iso: string) => Date.parse(iso);

describe('timeKey', () => {
  it('sorts by time down to the nanosecond, whatever the precision written', () => {
    const keys = [
      '2026-10-21T21:40:39Z',
      '2026-10-21T21:40:39.1Z',
      '2026-10-21T21:40:39.100000001Z',
      '2026-10-21T21:40:39.25Z',
      '2026-10-21T21:40:43.000123Z',
    ].map(timeKey);
    expect(keys).toEqual([...keys].sort());
    expect(new Set(keys).size).toBe(5);
    expect(timeKey('2026-10-21T21:40:39.100Z')).toBe(keyOfMs(ms('2026-10-21T21:40:39.100Z')));
  });

  it('rejects anything else', () => {
    for (const bad of ['', '2026-10-21 21:40:39Z', '2026-10-21T21:40:39+01:00', 'x']) {
      expect(timeKey(bad)).toBeNull();
    }
  });
});

describe('parseRunLogs', () => {
  it('keeps only well-formed sweepTrials run lines, oldest first', () => {
    const runs = parseRunLogs([
      line('2026-10-21T21:40:43.5Z', 0),
      line('2026-10-21T21:40:39.2Z', 1),
      line('2026-10-21T21:40:40Z', 0, 0, 'otherJob'),
      { timestamp: '2026-10-21T21:40:41Z', textPayload: 'sweepTrials failed for one company' },
      { timestamp: '2026-10-21T21:40:42Z', jsonPayload: { job: 'sweepTrials', expired: '1' } },
      null,
    ]);
    expect(runs.map((r) => [r.expired, r.failed])).toEqual([
      [1, 0],
      [0, 0],
    ]);
    expect(parseRunLogs(undefined)).toEqual([]);
  });
});

describe('which run is which (the reported failure, 2026-10-21)', () => {
  // The test trial was ended at 21:40:38.9 by a run that logged expired 1 at 21:40:39; the
  // forced second run logged expired 0 at 21:40:43. An older run logged before the end.
  const endedAt = ms('2026-10-21T21:40:38.900Z');
  const runs = parseRunLogs([
    line('2026-10-21T21:05:02Z', 3),
    line('2026-10-21T21:40:39.120Z', 1),
    line('2026-10-21T21:40:43.010Z', 0),
  ]);

  it('the ending run is the earliest line at or after the end that reports an expiry', () => {
    expect(endingRun(runs, endedAt)?.key).toBe(timeKey('2026-10-21T21:40:39.120Z'));
  });

  it('the quiet run is a later line with expired 0 and failed 0', () => {
    const ending = endingRun(runs, endedAt);
    if (ending === undefined) throw new Error('no ending run');
    expect(quietRunAfter(runs, ending)?.key).toBe(timeKey('2026-10-21T21:40:43.010Z'));
  });

  it("the ending run's own line never counts as the second run (the old check's false PASS)", () => {
    const onlyEnding = parseRunLogs([line('2026-10-21T21:40:39.120Z', 1)]);
    const ending = endingRun(onlyEnding, endedAt);
    if (ending === undefined) throw new Error('no ending run');
    expect(quietRunAfter(onlyEnding, ending)).toBeUndefined();
  });

  it('a run after the end that ended nothing is not the ending run (e.g. two briefly overlapping)', () => {
    const overlapping = parseRunLogs([
      line('2026-10-21T21:40:39.050Z', 0),
      line('2026-10-21T21:40:39.120Z', 1),
    ]);
    expect(endingRun(overlapping, endedAt)?.key).toBe(timeKey('2026-10-21T21:40:39.120Z'));
  });

  it('an earlier run with expiries is not the ending run', () => {
    expect(endingRun(parseRunLogs([line('2026-10-21T21:05:02Z', 3)]), endedAt)).toBeUndefined();
  });

  it('a later run that ended something, or failed, is not the quiet run', () => {
    const later = parseRunLogs([
      line('2026-10-21T21:40:39.120Z', 1),
      line('2026-10-21T21:40:43Z', 2),
      line('2026-10-21T21:41:50Z', 0, 1),
    ]);
    const ending = endingRun(later, endedAt);
    if (ending === undefined) throw new Error('no ending run');
    expect(quietRunAfter(later, ending)).toBeUndefined();
  });
});

describe('observe: quota and transient errors are never a verdict', () => {
  function fakeDeps(answers: Array<{ status: number; entries?: unknown }>) {
    let now = 0;
    const sleeps: number[] = [];
    const list = vi.fn(() => {
      const next = answers.shift() ?? { status: 200, entries: [] };
      return Promise.resolve({ status: next.status, entries: next.entries });
    });
    const deps: ObserveDeps = {
      list,
      now: () => now,
      sleep: (wait) => {
        sleeps.push(wait);
        now += wait;
        return Promise.resolve();
      },
    };
    return { deps, list, sleeps };
  }
  const quiet = [line('2026-10-21T21:40:43Z', 0)];
  const pickAny = (runs: ReturnType<typeof parseRunLogs>) => runs[0];

  it('429s and 503s back off (doubling, capped) and the run is still found', async () => {
    const { deps, sleeps } = fakeDeps([
      { status: 429 },
      { status: 429 },
      { status: 503 },
      { status: 429 },
      { status: 200, entries: quiet },
    ]);
    const result = await observe(deps, pickAny, 10 * 60_000);
    expect(result.kind).toBe('found');
    expect(sleeps).toEqual([2 * MIN_POLL_MS, 4 * MIN_POLL_MS, MAX_POLL_MS, MAX_POLL_MS]);
  });

  it('polls no faster than every 10 s when nothing is there yet, and calls onIdle', async () => {
    const { deps, sleeps } = fakeDeps([
      { status: 200, entries: [] },
      { status: 200, entries: quiet },
    ]);
    const onIdle = vi.fn(() => Promise.resolve());
    expect((await observe(deps, pickAny, 60_000, onIdle)).kind).toBe('found');
    expect(sleeps).toEqual([MIN_POLL_MS]);
    expect(onIdle).toHaveBeenCalledOnce();
  });

  it('a deadline reached while still throttled says so; nothing found never becomes PASS', async () => {
    const throttled = fakeDeps(Array.from({ length: 50 }, () => ({ status: 429 })));
    expect(await observe(throttled.deps, pickAny, 3 * 60_000)).toEqual({
      kind: 'timeout',
      throttled: true,
    });
    const empty = fakeDeps([]);
    expect(await observe(empty.deps, pickAny, 60_000)).toEqual({
      kind: 'timeout',
      throttled: false,
    });
  });

  it('a non-transient error (e.g. 403) stops at once with its status', async () => {
    const { deps, list } = fakeDeps([{ status: 403 }]);
    expect(await observe(deps, pickAny, 60_000)).toEqual({ kind: 'error', status: 403 });
    expect(list).toHaveBeenCalledOnce();
  });

  it('isTransient: quota and transient server errors only', () => {
    expect([429, 500, 502, 503, 504].every(isTransient)).toBe(true);
    expect([200, 400, 401, 403, 404].some(isTransient)).toBe(false);
  });
});
