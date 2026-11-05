import { IMPORT_COMMIT_STALL_MS } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import {
  announcementDue,
  commitNumbers,
  isStalled,
  newItemsLine,
  pausedText,
  quantityLine,
  resultHeading,
  shortageText,
} from './commit-progress';
import { jobFixture, summaryFixture, tsAt } from './import-fixtures.testkit';

const progress = (extra = {}) => ({
  nextDoc: 3,
  docsTotal: 5,
  applied: 580,
  skipped: 0,
  conflicts: 15,
  failed: 5,
  ...extra,
});

describe('commitNumbers (D-159 §7)', () => {
  it('rows done of the rows to import; the bar by the same count; the trouble so far', () => {
    const job = jobFixture({
      status: 'committing',
      summary: summaryFixture({ new: 400, updated: 600 }),
      progress: progress(),
    });
    expect(commitNumbers(job)).toEqual({
      done: 600,
      total: 1000,
      percent: 60,
      changedMeanwhile: 15,
      notImported: 5,
      references: false,
    });
  });

  it('while new names are made first, it says so', () => {
    const job = jobFixture({
      status: 'committing',
      summary: summaryFixture({
        new: 1,
        newReferences: { category: [], supplier: ['Acme', 'Bolt'], location: [] },
      }),
      progress: progress({ nextDoc: 0, applied: 0, conflicts: 0, failed: 0 }),
    });
    expect(commitNumbers(job).references).toBe(true);
    const later = jobFixture({
      ...job,
      progress: progress({ nextDoc: 0, references: 2, applied: 0, conflicts: 0, failed: 0 }),
    });
    expect(commitNumbers(later).references).toBe(false);
  });
});

describe('the bar and the line never disagree (the owner’s 6b review)', () => {
  it('3 of 3 rows is a full bar, whatever the row documents say', () => {
    const job = jobFixture({
      status: 'committing',
      summary: summaryFixture({ new: 1, updated: 2 }),
      progress: progress({ nextDoc: 1, docsTotal: 2, applied: 2, conflicts: 1, failed: 0 }),
    });
    expect(commitNumbers(job)).toMatchObject({ done: 3, total: 3, percent: 100 });
  });
});

describe('isStalled: Resume after 15 minutes without progress (the server decides)', () => {
  const at = Date.UTC(2026, 10, 4, 12);
  const job = (ms: number) =>
    jobFixture({ status: 'committing', progressAt: tsAt(ms), progress: progress() });
  it('not before 15 minutes; from then on', () => {
    expect(isStalled(job(at), at + IMPORT_COMMIT_STALL_MS - 1)).toBe(false);
    expect(isStalled(job(at), at + IMPORT_COMMIT_STALL_MS)).toBe(true);
  });
  it('only a running commit', () => {
    expect(isStalled(jobFixture({ status: 'paused', progressAt: tsAt(0) }), at)).toBe(false);
  });
});

describe('pausedText', () => {
  it.each([
    ['read_only', 'Paused because this company can’t make changes right now. Resume once it can.'],
    [
      'committer',
      'Paused because Sam Lee stopped being a manager while it ran. Any manager can resume it.',
    ],
    ['retries', 'Paused after repeated errors on our side. Resume to try again.'],
  ] as const)('%s', (reason, text) => {
    expect(pausedText(reason, 'Sam Lee', false)).toBe(text);
  });

  it('the viewer is the person it ran as: “you” (the owner’s 6b review)', () => {
    expect(pausedText('committer', 'Morgan Manager', true)).toBe(
      'Paused because you stopped being a manager while it ran. Resume to continue.',
    );
  });

  it('without the committer’s name', () => {
    expect(pausedText('committer', undefined, false)).toBe(
      'Paused because the person importing stopped being a manager while it ran. Any manager can resume it.',
    );
  });
});

describe('the confirm sheet’s stock lines (§7; the owner’s staging test)', () => {
  it.each([
    ['set', 5, 'Stock quantities will change for 5 items: the file’s numbers replace them.'],
    ['add', 1, 'Stock quantities will change for 1 item: the file’s numbers are added to them.'],
    ['ignore', 0, 'Stock quantities won’t change for items you already have.'],
    ['set', 0, 'Stock quantities won’t change for items you already have.'],
  ] as const)('%s, %i changing', (mode, n, text) => {
    expect(quantityLine(mode, n)).toBe(text);
  });

  it('new items start with the file’s quantity, or at 0 when quantities aren’t read', () => {
    expect(newItemsLine('set', 3)).toBe('New items start with the file’s quantity.');
    expect(newItemsLine('add', 1)).toBe('New items start with the file’s quantity.');
    expect(newItemsLine('ignore', 2)).toBe('New items start at 0.');
    expect(newItemsLine('set', 0)).toBeNull();
  });
});

describe('resultHeading', () => {
  it.each([
    ['completed', 'Import finished'],
    ['completed_with_errors', 'Import finished with problems'],
    ['cancelled', 'Import stopped'],
  ] as const)('%s', (status, text) => {
    expect(resultHeading(status)).toBe(text);
  });
});

describe('announcementDue: the live region at most every 10 s, and at each quarter', () => {
  it('a new quarter is announced at once; within a quarter, after 10 s', () => {
    expect(announcementDue({ percent: 10, at: 0 }, { percent: 26, at: 1000 })).toBe(true);
    expect(announcementDue({ percent: 10, at: 0 }, { percent: 20, at: 9_999 })).toBe(false);
    expect(announcementDue({ percent: 10, at: 0 }, { percent: 20, at: 10_000 })).toBe(true);
    expect(announcementDue(null, { percent: 0, at: 0 })).toBe(true);
  });
});

describe('shortageText (§8)', () => {
  it.each([
    [4, 1, '4 items are now low, 1 is out'],
    [4, 2, '4 items are now low, 2 are out'],
    [1, 0, '1 item is now low'],
    [0, 1, '1 item is out'],
    [0, 3, '3 items are out'],
    [0, 0, ''],
  ])('%i low, %i out', (low, out, text) => {
    expect(shortageText(low, out)).toBe(text);
  });
});
