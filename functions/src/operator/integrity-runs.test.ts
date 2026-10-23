import { describe, expect, it } from 'vitest';

import { integrityVerdict, parseIntegrityLogs } from './integrity-runs';

/** The items cloud check's integrity line (D-092): reading the job's log lines. */
const SINCE = Date.parse('2026-10-23T12:00:00Z');
const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const DRIFT = 'D'.repeat(20);

const run = (timestamp: string, failed = 0, mismatchesConfirmed = 1) => ({
  timestamp,
  severity: 'INFO',
  jsonPayload: {
    job: 'integrityCheck',
    companies: 3,
    itemsChecked: 9,
    failed,
    mismatchesConfirmed,
  },
});
const mismatch = (timestamp: string, companyId: string, itemId: string) => ({
  timestamp,
  severity: 'ERROR',
  jsonPayload: { job: 'integrityCheck', companyId, itemId },
});
const verdict = (entries: unknown[]) =>
  integrityVerdict(parseIntegrityLogs(entries), SINCE, A, DRIFT);

describe('parseIntegrityLogs', () => {
  it('keeps run and mismatch lines, oldest first; ignores everything else', () => {
    const logs = parseIntegrityLogs([
      run('2026-10-23T12:01:05.5Z'),
      mismatch('2026-10-23T12:01:04Z', A, DRIFT),
      {
        timestamp: '2026-10-23T12:01:00Z',
        severity: 'WARNING',
        jsonPayload: { job: 'integrityCheck', companyId: A },
      },
      {
        timestamp: '2026-10-23T12:01:00Z',
        severity: 'INFO',
        jsonPayload: { job: 'sweepTrials', failed: 0 },
      },
      {
        timestamp: '2026-10-23T12:01:00Z',
        severity: 'INFO',
        jsonPayload: { job: 'integrityCheck', failed: '0', mismatchesConfirmed: 0 },
      },
      {
        timestamp: 'yesterday',
        severity: 'ERROR',
        jsonPayload: { job: 'integrityCheck', companyId: A, itemId: DRIFT },
      },
      null,
    ]);
    expect(logs.runs).toHaveLength(1);
    expect(logs.mismatches).toEqual([expect.objectContaining({ companyId: A, itemId: DRIFT })]);
    expect(parseIntegrityLogs(undefined)).toEqual({ runs: [], mismatches: [] });
  });
});

describe('integrityVerdict', () => {
  it('passes on a run after the drift that reported exactly the drifted item in this company', () => {
    expect(
      verdict([
        mismatch('2026-10-23T12:01:04Z', A, DRIFT),
        mismatch('2026-10-23T12:01:04Z', B, 'x'.repeat(20)), // another company: not ours to judge
        run('2026-10-23T12:01:05Z'),
      ]),
    ).toEqual({ kind: 'pass' });
  });

  it('a mismatch on any other item of this company fails it', () => {
    expect(
      verdict([
        mismatch('2026-10-23T12:01:04Z', A, DRIFT),
        mismatch('2026-10-23T12:01:04Z', A, 'C'.repeat(20)),
        run('2026-10-23T12:01:05Z'),
      ]),
    ).toEqual({ kind: 'false-mismatch' });
  });

  it('a run that failed a company fails it (e.g. the index is missing)', () => {
    expect(verdict([run('2026-10-23T12:01:05Z', 2, 0)])).toEqual({ kind: 'failed', failed: 2 });
  });

  it('waits: no run yet, only runs from before the drift, or a run without the drift line', () => {
    expect(verdict([])).toEqual({ kind: 'wait' });
    expect(
      verdict([mismatch('2026-10-23T11:59:00Z', A, DRIFT), run('2026-10-23T11:59:01Z')]),
    ).toEqual({ kind: 'wait' });
    expect(verdict([run('2026-10-23T12:00:30Z', 0, 0)])).toEqual({ kind: 'wait' });
    // A run from before the drift is not this check's run, even if it failed a company.
    expect(verdict([run('2026-10-23T11:59:01Z', 1, 0)])).toEqual({ kind: 'wait' });
  });

  it('a later run that reports the drift passes after an earlier run that did not', () => {
    expect(
      verdict([
        run('2026-10-23T12:00:30Z', 0, 0),
        mismatch('2026-10-23T12:02:04Z', A, DRIFT),
        run('2026-10-23T12:02:05Z'),
      ]),
    ).toEqual({ kind: 'pass' });
  });

  it('a drift line logged after the run line belongs to a later run', () => {
    expect(
      verdict([run('2026-10-23T12:01:05Z', 0, 0), mismatch('2026-10-23T12:01:06Z', A, DRIFT)]),
    ).toEqual({ kind: 'wait' });
  });
});
