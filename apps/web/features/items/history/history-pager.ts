/**
 * An item's History (D-083, D-085): one timeline, newest first, merged from its sources
 * (managers: the item's audit entries and its stock movements; employees: movements only; and,
 * under All and Restock, the item's restock steps for every member, D-137).
 *
 * Each source is read 25 at a time with its own cursor and kept in a buffer. A page takes the
 * newest 25 across the buffers; a source is read again only when its buffer is empty and it has
 * more. A buffer starts a page with at least 0 and gets at most one refill of 25, so a page costs
 * at most 25 reads per source (50 for managers, 25 for employees), and every document is read
 * once per visit. At most 8 pages (200 entries).
 */
export const HISTORY_PAGE_SIZE = 25;
export const MAX_HISTORY_PAGES = 8;

export interface HistoryEntry {
  /** Unique across sources: "audit:<id>", "movement:<id>" or "restock:<report>:<step>". */
  key: string;
  kind: 'audit' | 'movement' | 'restock';
  id: string;
  /** Milliseconds since the epoch. */
  at: number;
}

export interface SourcePage<E extends HistoryEntry, C> {
  entries: E[];
  /** Where the next read starts; null when this read was the last. */
  cursor: C | null;
}

export type FetchSource<E extends HistoryEntry, C> = (after: C | null) => Promise<SourcePage<E, C>>;

interface SourceState<E extends HistoryEntry, C> {
  fetch: FetchSource<E, C>;
  buffer: E[];
  cursor: C | null;
  started: boolean;
  done: boolean;
}

const KIND_ORDER: Record<HistoryEntry['kind'], number> = { audit: 0, restock: 1, movement: 2 };

/**
 * Newest first; at the same moment an audit entry, then a restock step, then a movement; then by
 * ID, descending.
 */
export function newerFirst(a: HistoryEntry, b: HistoryEntry): number {
  if (a.at !== b.at) return b.at - a.at;
  if (a.kind !== b.kind) return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

export interface HistoryPage<E extends HistoryEntry> {
  entries: E[];
  /** Whether "Load more" can bring older entries. */
  more: boolean;
  /** The page cap was reached while there was more. */
  capped: boolean;
}

export interface HistoryPager<E extends HistoryEntry> {
  next(): Promise<HistoryPage<E>>;
}

export function createHistoryPager<E extends HistoryEntry, C>(
  fetchers: ReadonlyArray<FetchSource<E, C>>,
  pageSize = HISTORY_PAGE_SIZE,
  maxPages = MAX_HISTORY_PAGES,
): HistoryPager<E> {
  const sources: Array<SourceState<E, C>> = fetchers.map((fetch) => ({
    fetch,
    buffer: [],
    cursor: null,
    started: false,
    done: false,
  }));
  let pages = 0;

  const refill = async (source: SourceState<E, C>) => {
    const page = await source.fetch(source.started ? source.cursor : null);
    source.started = true;
    source.buffer.push(...page.entries);
    source.cursor = page.cursor;
    source.done = page.cursor === null;
  };
  const hasMore = () => sources.some((s) => s.buffer.length > 0 || !s.done);

  return {
    async next() {
      const entries: E[] = [];
      while (entries.length < pageSize) {
        // An empty buffer that may still have older entries must be read before anything is
        // taken: its next entry could be the newest.
        const empty = sources.filter((s) => s.buffer.length === 0 && !s.done);
        await Promise.all(empty.map(refill));
        const candidates = sources.filter((s) => s.buffer.length > 0);
        if (candidates.length === 0) break;
        let newest = candidates[0];
        for (const s of candidates) {
          const head = s.buffer[0];
          const best = newest?.buffer[0];
          if (head !== undefined && best !== undefined && newerFirst(head, best) < 0) newest = s;
        }
        const taken = newest?.buffer.shift();
        if (taken !== undefined) entries.push(taken);
      }
      pages += 1;
      const more = hasMore();
      return { entries, more: more && pages < maxPages, capped: more && pages >= maxPages };
    },
  };
}
