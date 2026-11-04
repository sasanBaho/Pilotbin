import { IMPORT_JOB_STATUSES, type ImportJobStatus } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import {
  IMPORT_STEP_TITLES,
  importCountsText,
  importStatusLabel,
  stageOf,
  stepNumberOf,
} from './import-steps';
import { jobFixture, summaryFixture } from './import-fixtures.testkit';

const ts = (ms: number) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000), nanoseconds: 0 });

describe('stageOf: the job page shows the step its status is at (D-159 §4)', () => {
  it.each<[ImportJobStatus | null, string]>([
    [null, 'file'],
    ['uploaded', 'file'],
    ['parsing', 'reading'],
    ['needs_mapping', 'mapping'],
    ['validating', 'checking'],
    ['preview_ready', 'preview'],
    ['committing', 'importing'],
    ['paused', 'importing'],
    ['completed', 'finished'],
    ['completed_with_errors', 'finished'],
    ['failed', 'failed'],
    ['expired', 'ended'],
  ])('%s → %s', (status, stage) => {
    expect(stageOf(status === null ? null : { status })).toBe(stage);
  });

  it('a cancelled job is finished only when its commit had started', () => {
    expect(stageOf({ status: 'cancelled' })).toBe('ended');
    expect(stageOf({ status: 'cancelled', committedAt: ts(1) })).toBe('finished');
  });

  it('every status has a stage', () => {
    for (const status of IMPORT_JOB_STATUSES) expect(stageOf({ status })).toBeTruthy();
  });
});

describe('the step line', () => {
  it('has five steps, in order', () => {
    expect(IMPORT_STEP_TITLES).toEqual(['File', 'Sheet', 'Columns', 'Options', 'Preview']);
    expect(stepNumberOf('columns')).toBe(3);
    expect(stepNumberOf('preview')).toBe(5);
  });
});

describe('importStatusLabel: Past imports’ pills', () => {
  it.each<[ImportJobStatus, string]>([
    ['uploaded', 'Not imported yet'],
    ['parsing', 'Not imported yet'],
    ['needs_mapping', 'Not imported yet'],
    ['validating', 'Not imported yet'],
    ['preview_ready', 'Not imported yet'],
    ['paused', 'Paused'],
    ['completed', 'Finished'],
    ['completed_with_errors', 'Finished with problems'],
    ['cancelled', 'Cancelled'],
    ['failed', 'Couldn’t read the file'],
    ['expired', 'Expired'],
  ])('%s says “%s”', (status, text) => {
    expect(importStatusLabel(jobFixture({ status })).text).toBe(text);
  });

  it('a running commit says how far it is', () => {
    const job = jobFixture({
      status: 'committing',
      progress: { nextDoc: 2, docsTotal: 5, applied: 100, skipped: 0, conflicts: 0, failed: 0 },
    });
    expect(importStatusLabel(job)).toEqual({ text: 'Importing… 40%', tone: 'progress' });
  });

  it('tones: green done, honey paused or with problems, grey otherwise', () => {
    expect(importStatusLabel(jobFixture({ status: 'completed' })).tone).toBe('done');
    expect(importStatusLabel(jobFixture({ status: 'paused' })).tone).toBe('attention');
    expect(importStatusLabel(jobFixture({ status: 'completed_with_errors' })).tone).toBe(
      'attention',
    );
    expect(importStatusLabel(jobFixture({ status: 'failed' })).tone).toBe('plain');
  });
});

describe('importCountsText', () => {
  it('a preview: what it found, leaving out zeros', () => {
    const job = jobFixture({
      status: 'preview_ready',
      summary: summaryFixture({ new: 45, updated: 120, unchanged: 300, problem: 12 }),
    });
    expect(importCountsText(job)).toBe('45 new, 120 updated, 12 with problems');
    const one = jobFixture({ status: 'preview_ready', summary: summaryFixture({ updated: 1 }) });
    expect(importCountsText(one)).toBe('1 updated');
  });

  it('a cancelled commit says how far it got', () => {
    const job = jobFixture({
      status: 'cancelled',
      committedAt: ts(1),
      summary: summaryFixture({ new: 10 }),
      progress: { nextDoc: 1, docsTotal: 2, applied: 600, skipped: 0, conflicts: 0, failed: 0 },
    });
    expect(importCountsText(job)).toBe('Stopped after 600 rows');
  });

  it('a finished commit: its result, leaving out zeros (D-159 §9)', () => {
    const job = jobFixture({
      status: 'completed_with_errors',
      summary: summaryFixture({ new: 50, updated: 120, problem: 12 }),
      result: {
        created: 45,
        updated: 118,
        changedMeanwhile: 2,
        notImported: 14,
        lowCount: 0,
        outCount: 0,
        items: [],
        notApplied: [],
      },
    });
    expect(importCountsText(job)).toBe('45 new, 118 updated, 2 changed meanwhile, 14 not imported');
  });

  it('nothing to say before a preview', () => {
    expect(importCountsText(jobFixture({ status: 'needs_mapping' }))).toBe('');
  });
});
