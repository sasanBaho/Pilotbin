import { beforeEach, describe, expect, it, vi } from 'vitest';

import { jobFixture, sheetDocFixture } from '../import-fixtures.testkit';

/**
 * The import screens' reads (D-159 §11, DATABASE_SCHEMA §7): every query bounded, row pages by a
 * fixed document ID (one read for 50 rows, no index), and the shapes the rules suite runs.
 */
const fs = vi.hoisted(() => {
  const fake: {
    calls: unknown[][];
    docs: Array<{ id: string; data: () => unknown }>;
    one: unknown;
  } = { calls: [], docs: [], one: undefined };
  return fake;
});
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...path: string[]) => ({ path: path.join('/') }),
  doc: (_db: unknown, ...path: string[]) => ({ path: path.join('/') }),
  query: (ref: { path: string }, ...constraints: unknown[]) => ({ path: ref.path, constraints }),
  orderBy: (field: string, direction: string) => ['orderBy', field, direction],
  limit: (n: number) => ['limit', n],
  startAfter: (cursor: unknown) => ['startAfter', cursor],
  getDocs: (q: unknown) => {
    fs.calls.push(['getDocs', q]);
    return Promise.resolve({ docs: fs.docs });
  },
  getDoc: (ref: unknown) => {
    fs.calls.push(['getDoc', ref]);
    return Promise.resolve({ data: () => fs.one });
  },
}));

import {
  fetchPastImports,
  fetchRowsPage,
  fetchSavedMappings,
  fetchSheetPreview,
  PAST_IMPORTS_PAGE_SIZE,
} from './import-reads';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const JOB = 'JobJobJobJobJobJob01';
const db = {} as never;

beforeEach(() => {
  fs.calls.length = 0;
  fs.docs = [];
  fs.one = undefined;
});

describe('import reads', () => {
  it('Past imports: newest first, 25 a page, after the cursor', async () => {
    fs.docs = [{ id: JOB, data: () => jobFixture() }];
    const page = await fetchPastImports(db, C, { id: 'cursor' } as never);
    expect(PAST_IMPORTS_PAGE_SIZE).toBe(25);
    expect(fs.calls).toEqual([
      [
        'getDocs',
        {
          path: `companies/${C}/importJobs`,
          constraints: [
            ['orderBy', 'createdAt', 'desc'],
            ['startAfter', { id: 'cursor' }],
            ['limit', 25],
          ],
        },
      ],
    ]);
    expect(page.entries.map((e) => e.id)).toEqual([JOB]);
    expect(page.cursor).toBeNull();
  });

  it('a malformed job is skipped', async () => {
    fs.docs = [{ id: JOB, data: () => ({ status: 'nope' }) }];
    expect((await fetchPastImports(db, C, null)).entries).toEqual([]);
  });

  it('a sheet’s first rows and a row page are one read each, by a fixed ID', async () => {
    fs.one = sheetDocFixture();
    await fetchSheetPreview(db, C, JOB, 1);
    fs.one = undefined;
    expect(await fetchRowsPage(db, C, JOB, 'updated', 2)).toBeNull();
    expect(fs.calls).toEqual([
      ['getDoc', { path: `companies/${C}/importJobs/${JOB}/rows/sheet_0002` }],
      ['getDoc', { path: `companies/${C}/importJobs/${JOB}/rows/update_0003` }],
    ]);
  });

  it('saved mappings: at most 20, read once', async () => {
    await fetchSavedMappings(db, C);
    expect(fs.calls).toEqual([
      ['getDocs', { path: `companies/${C}/importTemplates`, constraints: [['limit', 20]] }],
    ]);
  });
});
