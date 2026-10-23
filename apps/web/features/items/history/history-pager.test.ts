import { describe, expect, it } from 'vitest';

import {
  createHistoryPager,
  newerFirst,
  type FetchSource,
  type HistoryEntry,
} from './history-pager';

/** History paging (D-085): merge order, reads per page, the cap. */
const entry = (kind: 'audit' | 'movement', id: string, at: number): HistoryEntry => ({
  key: `${kind}:${id}`,
  kind,
  id,
  at,
});

/** A source over a fixed list (newest first), counting reads like Firestore bills them. */
function source(list: HistoryEntry[], size = 25) {
  const stats = { calls: 0, docs: 0 };
  const fetch: FetchSource<HistoryEntry, number> = (after) => {
    stats.calls += 1;
    const start = after ?? 0;
    const entries = list.slice(start, start + size);
    stats.docs += Math.max(1, entries.length); // an empty query still bills one read
    return Promise.resolve({
      entries,
      cursor: entries.length === size ? start + size : null,
    });
  };
  return { fetch, stats };
}
const series = (kind: 'audit' | 'movement', n: number, from: number, step: number) =>
  Array.from({ length: n }, (_, i) =>
    entry(kind, `${kind[0] ?? ''}${String(i).padStart(3, '0')}`, from - i * step),
  );

describe('order', () => {
  it('newest first; at the same moment an audit entry first, then the higher ID', () => {
    const list = [
      entry('movement', 'b', 5),
      entry('audit', 'a', 5),
      entry('movement', 'c', 5),
      entry('audit', 'z', 9),
    ].sort(newerFirst);
    expect(list.map((e) => e.key)).toEqual(['audit:z', 'audit:a', 'movement:c', 'movement:b']);
  });

  it('merges two sources into one timeline across pages, each entry once', async () => {
    const audit = source(series('audit', 30, 10_000, 7));
    const moves = source(series('movement', 40, 10_003, 5));
    const pager = createHistoryPager([audit.fetch, moves.fetch]);
    const seen: HistoryEntry[] = [];
    for (;;) {
      const page = await pager.next();
      seen.push(...page.entries);
      if (!page.more) break;
    }
    expect(seen).toHaveLength(70);
    expect(new Set(seen.map((e) => e.key)).size).toBe(70);
    expect([...seen].sort(newerFirst)).toEqual(seen);
  });
});

describe('reads (D-083: at most 25 per source per page)', () => {
  it('a manager page reads at most 50; nothing is read twice', async () => {
    const audit = source(series('audit', 60, 10_000, 1));
    const moves = source(series('movement', 60, 9_000, 1));
    const pager = createHistoryPager([audit.fetch, moves.fetch]);
    await pager.next();
    expect(audit.stats.docs + moves.stats.docs).toBe(50);
    // The audit entries are all newer: page 2 needs the audit source only.
    await pager.next();
    expect(audit.stats.calls).toBe(2);
    expect(moves.stats.calls).toBe(1);
    expect(audit.stats.docs + moves.stats.docs).toBe(75);
  });

  it('an employee page (one source) reads at most 25', async () => {
    const moves = source(series('movement', 60, 9_000, 1));
    const pager = createHistoryPager([moves.fetch]);
    const page = await pager.next();
    expect(page.entries).toHaveLength(25);
    expect(moves.stats.docs).toBe(25);
  });

  it('empty sources: no entries, nothing more, one read each', async () => {
    const audit = source([]);
    const moves = source([]);
    const page = await createHistoryPager([audit.fetch, moves.fetch]).next();
    expect(page).toEqual({ entries: [], more: false, capped: false });
    expect(audit.stats.docs + moves.stats.docs).toBe(2);
  });
});

describe('the cap', () => {
  it('stops after 8 pages (200 entries) and says so; fewer than that ends plainly', async () => {
    const pager = createHistoryPager([source(series('movement', 300, 100_000, 1)).fetch]);
    for (let i = 1; i <= 7; i += 1) expect((await pager.next()).more).toBe(true);
    expect(await pager.next()).toMatchObject({ more: false, capped: true });

    const short = createHistoryPager([source(series('movement', 30, 100_000, 1)).fetch]);
    expect(await short.next()).toMatchObject({ more: true, capped: false });
    expect(await short.next()).toMatchObject({ more: false, capped: false });
  });
});
