import { readFileSync } from 'node:fs';

import type { CompanyId } from '@pilotbin/shared';
import { describe, expect, it, vi } from 'vitest';

import {
  CHANGED_WINDOW_MS,
  MISMATCH_LOG_CAP,
  quantityMatches,
  RECHECK_DELAY_MS,
  runIntegrityCheck,
  runIntegrityJob,
  type CheckedItem,
  type IntegrityResult,
  type IntegrityStore,
} from './integrity-check';
import { inRange, rangeForRun, ROTATION_RANGES } from './rotation';

/** integrityCheck (D-092) against a fake store: what is checked, found, confirmed and logged. */
const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const NOW = new Date(Date.UTC(2026, 9, 23, 3, 15));
const today = rangeForRun(NOW.getTime()).range;
/** An ID in today's range, and one outside it. */
const idIn = (tail: string) => `${today.from ?? '0'}${tail}`.padEnd(20, 'A').slice(0, 20);
const otherRange = ROTATION_RANGES.find((r) => r !== today) ?? today;
const idOut = (tail: string) => `${otherRange.from ?? '0'}${tail}`.padEnd(20, 'A').slice(0, 20);

interface FakeItem extends CheckedItem {
  company: CompanyId;
  updatedMs: number;
  sum: number;
}

function fakeStore(items: FakeItem[]) {
  const reads: string[] = [];
  const store: IntegrityStore = {
    companies: () => Promise.resolve([...new Set(items.map((i) => i.company))].sort()),
    changedItems: (company, since) =>
      Promise.resolve(items.filter((i) => i.company === company && i.updatedMs >= since.getTime())),
    itemsInRange: (company, range) =>
      Promise.resolve(items.filter((i) => i.company === company && inRange(i.id, range))),
    item: (company, id) =>
      Promise.resolve(items.find((i) => i.company === company && i.id === id) ?? null),
    movementSum: (company, id) => {
      reads.push(id);
      return Promise.resolve(items.find((i) => i.company === company && i.id === id)?.sum ?? 0);
    },
  };
  return { store, reads };
}

function run(store: IntegrityStore, sleep = vi.fn(() => Promise.resolve())) {
  const mismatches: Array<[string, string]> = [];
  const overCap: number[] = [];
  const failures: string[] = [];
  return {
    sleep,
    mismatches,
    overCap,
    failures,
    result: runIntegrityCheck({
      store,
      now: () => NOW,
      sleep,
      onMismatch: (company, item) => mismatches.push([company, item]),
      onMismatchesOverCap: (n) => overCap.push(n),
      onFailure: (company) => failures.push(company),
    }),
  };
}

const item = (extra: Partial<FakeItem> & { id: string }): FakeItem => ({
  company: A,
  quantity: 10,
  precision: 0,
  updatedMs: NOW.getTime() - 60_000,
  sum: 10,
  ...extra,
});

describe('what is checked', () => {
  it('items changed in the last 25 hours, plus today’s seventh; archived alike; each once', async () => {
    const changed = item({ id: idOut('changed') });
    const oldInRange = item({ id: idIn('old'), updatedMs: 0 });
    const oldOutOfRange = item({ id: idOut('old'), updatedMs: 0 });
    const both = item({ id: idIn('both') });
    const edge = item({ id: idOut('edge'), updatedMs: NOW.getTime() - CHANGED_WINDOW_MS });
    // 24½ hours: a run that starts late or runs long still overlaps yesterday's.
    const late = item({ id: idOut('late'), updatedMs: NOW.getTime() - 24.5 * 3_600_000 });
    const tooOld = item({ id: idOut('tooOld'), updatedMs: NOW.getTime() - 25.5 * 3_600_000 });
    // Archived items have the same fields; the store doesn't filter by status (see the
    // emulator test for the real queries).
    const { store, reads } = fakeStore([
      changed,
      oldInRange,
      oldOutOfRange,
      both,
      edge,
      late,
      tooOld,
    ]);
    const { result } = run(store);
    expect(await result).toMatchObject({ companies: 1, itemsChecked: 5, mismatchesFound: 0 });
    expect(reads.sort()).toEqual([changed.id, oldInRange.id, both.id, edge.id, late.id].sort());
  });
});

describe('drift', () => {
  it('a quantity that disagrees with its movements is reported after the second look, and not repaired', async () => {
    const drifted = item({ id: idIn('drift'), quantity: 10, sum: 8 });
    const fine = item({ id: idIn('fine') });
    const { store } = fakeStore([drifted, fine]);
    const { result, sleep, mismatches } = run(store);
    expect(await result).toMatchObject({ mismatchesFound: 1, mismatchesConfirmed: 1 });
    expect(sleep).toHaveBeenCalledWith(RECHECK_DELAY_MS);
    expect(mismatches).toEqual([[A, drifted.id]]);
    expect(drifted).toMatchObject({ quantity: 10, sum: 8 });
  });

  it('a mismatch gone by the second look (a change landing between the reads) is not reported', async () => {
    const moving = item({ id: idIn('moving'), quantity: 10, sum: 9 });
    const { store } = fakeStore([moving]);
    const sleep = vi.fn(() => {
      moving.sum = 10; // the movement that was in flight has landed
      return Promise.resolve();
    });
    const { result, mismatches } = run(store, sleep);
    expect(await result).toMatchObject({ mismatchesFound: 1, mismatchesConfirmed: 0 });
    expect(mismatches).toEqual([]);
  });

  it('no movements but a quantity is a mismatch; no movements and 0 is not', async () => {
    const orphan = item({ id: idIn('orphan'), quantity: 4, sum: 0 });
    const empty = item({ id: idIn('empty'), quantity: 0, sum: 0 });
    const { store } = fakeStore([orphan, empty]);
    const { result, mismatches } = run(store);
    expect(await result).toMatchObject({ itemsChecked: 2, mismatchesConfirmed: 1 });
    expect(mismatches).toEqual([[A, orphan.id]]);
  });

  it('nothing to look at twice: no second look, no waiting', async () => {
    const { store } = fakeStore([item({ id: idIn('fine') })]);
    const { result, sleep } = run(store);
    await result;
    expect(sleep).not.toHaveBeenCalled();
  });

  it('one company failing doesn’t stop the others', async () => {
    const { store } = fakeStore([
      item({ id: idIn('a'), company: A }),
      item({ id: idIn('b'), company: B, quantity: 3, sum: 1 }),
    ]);
    const broken: IntegrityStore = {
      ...store,
      changedItems: (company, since) =>
        company === A ? Promise.reject(new Error('boom')) : store.changedItems(company, since),
    };
    const { result, failures, mismatches } = run(broken);
    expect(await result).toMatchObject({ companies: 2, failed: 1, mismatchesConfirmed: 1 });
    expect(failures).toEqual([A]);
    expect(mismatches).toEqual([[B, idIn('b')]]);
  });
});

describe('the cap on mismatch lines (D-175)', () => {
  const drifted = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      item({ id: idIn(`d${String(i).padStart(3, '0')}`), quantity: 10, sum: 7 }),
    );

  it(`at most ${String(MISMATCH_LOG_CAP)} lines; the rest counted in one line, and in the result`, async () => {
    const { store } = fakeStore(drifted(MISMATCH_LOG_CAP + 12));
    const { result, mismatches, overCap } = run(store);
    expect(await result).toMatchObject({
      mismatchesConfirmed: MISMATCH_LOG_CAP + 12,
      mismatchesNotLogged: 12,
    });
    expect(mismatches).toHaveLength(MISMATCH_LOG_CAP);
    expect(overCap).toEqual([12]);
  });

  it('exactly the cap: every mismatch its own line, and no over-the-cap line', async () => {
    const { store } = fakeStore(drifted(MISMATCH_LOG_CAP));
    const { result, mismatches, overCap } = run(store);
    expect(await result).toMatchObject({ mismatchesNotLogged: 0 });
    expect(mismatches).toHaveLength(MISMATCH_LOG_CAP);
    expect(overCap).toEqual([]);
  });

  it('the cap is 50', () => {
    expect(MISMATCH_LOG_CAP).toBe(50);
  });
});

describe('the heartbeat (D-175)', () => {
  const job = (store: IntegrityStore) => {
    const completed: IntegrityResult[] = [];
    const promise = runIntegrityJob({
      store,
      now: () => NOW,
      sleep: () => Promise.resolve(),
      onMismatch: () => undefined,
      onMismatchesOverCap: () => undefined,
      onFailure: () => undefined,
      onCompleted: (r) => completed.push(r),
    });
    return { promise, completed };
  };

  it('a clean run: exactly one heartbeat, with the counts', async () => {
    const { store } = fakeStore([item({ id: idIn('fine') })]);
    const { promise, completed } = job(store);
    await promise;
    expect(completed).toEqual([
      {
        companies: 1,
        itemsChecked: 1,
        mismatchesFound: 0,
        mismatchesConfirmed: 0,
        mismatchesNotLogged: 0,
        rotation: rangeForRun(NOW.getTime()).index,
        failed: 0,
      },
    ]);
  });

  it('a run with drift, or a company it couldn’t check, still completes: one heartbeat, saying so', async () => {
    const { store } = fakeStore([
      item({ id: idIn('a'), company: A }),
      item({ id: idIn('b'), company: B, quantity: 3, sum: 1 }),
    ]);
    const broken: IntegrityStore = {
      ...store,
      changedItems: (company, since) =>
        company === A ? Promise.reject(new Error('boom')) : store.changedItems(company, since),
    };
    const { promise, completed } = job(broken);
    await promise;
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({ failed: 1, mismatchesConfirmed: 1 });
  });

  it('a run that throws logs no heartbeat', async () => {
    const { store } = fakeStore([]);
    const { promise, completed } = job({
      ...store,
      companies: () => Promise.reject(new Error('unavailable')),
    });
    await expect(promise).rejects.toThrow('unavailable');
    expect(completed).toEqual([]);
  });

  it('the scheduled function reports through the job: the cap and the heartbeat are wired', () => {
    const handler = readFileSync(
      new URL('../handlers/integrity-check.ts', import.meta.url),
      'utf8',
    );
    expect(handler).toMatch(/await runIntegrityJob\(/);
    expect(handler).not.toMatch(/runIntegrityCheck\(/);
    expect(handler).toMatch(/onCompleted: logIntegrityRun/);
    expect(handler).toMatch(/onMismatchesOverCap: logIntegrityMismatchesOverCap/);
  });
});

describe('the tolerance: half a step at the item’s precision', () => {
  it('float noise matches; a real difference of one step doesn’t', () => {
    expect(quantityMatches(0.3, 0.1 + 0.2, 2)).toBe(true);
    expect(quantityMatches(0.31, 0.3, 2)).toBe(false);
    expect(quantityMatches(5, 5.0000001, 0)).toBe(true);
    expect(quantityMatches(5, 4, 0)).toBe(false);
    expect(quantityMatches(1.234, 1.235, 3)).toBe(false);
  });
});

describe('read-only, IDs only', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

  it('the Firestore store writes nothing', () => {
    expect(read('../repo/integrity-store.ts')).not.toMatch(
      /\.(set|update|create|delete|add|batch|runTransaction|recursiveDelete)\(/,
    );
  });
});
