import type * as Firestore from 'firebase/firestore';
import { Timestamp } from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The restock steps in an item's History (D-137): reports newest first, their steps only until a
 * page of 25 is filled, filters, and never a note. Firestore is faked by query shape.
 */
const store = vi.hoisted(() => ({
  /** Report ID → its document and its steps. */
  reports: new Map<string, { data: Record<string, unknown>; steps: Array<[string, unknown]> }>(),
  queries: [] as string[],
  /** The reports query fails, as while its index is still building. */
  failReports: false,
}));

vi.mock('firebase/firestore', async (importOriginal) => {
  const real = await importOriginal<typeof Firestore>();
  type Shape = { path: string[]; constraints: unknown[] };
  const doc = (id: string, data: unknown) => ({ id, data: () => data });
  return {
    ...real,
    collection: (_db: unknown, ...path: string[]) => ({ path, constraints: [] }) as Shape,
    query: (base: Shape, ...constraints: unknown[]) => ({ path: base.path, constraints }),
    where: (field: string, op: string, value: unknown) => ({ kind: 'where', field, op, value }),
    orderBy: (field: unknown, dir: string) => ({ kind: 'orderBy', field, dir }),
    documentId: () => '__name__',
    limit: (n: number) => ({ kind: 'limit', n }),
    startAfter: (snapshot: { id: string }) => ({ kind: 'startAfter', id: snapshot.id }),
    getDocs: (q: Shape) => {
      const last = q.path.at(-1);
      if (last === 'history') {
        const reportId = q.path.at(-2) ?? '';
        store.queries.push(`steps:${reportId}`);
        const steps = store.reports.get(reportId)?.steps ?? [];
        return Promise.resolve({ docs: steps.map(([id, data]) => doc(id, data)) });
      }
      if (last === 'stockMovements' || last === 'auditLog') return Promise.resolve({ docs: [] });
      store.queries.push('reports');
      if (store.failReports) {
        return Promise.reject(
          Object.assign(new Error('index building'), { code: 'failed-precondition' }),
        );
      }
      const filters = q.constraints as Array<{
        kind: string;
        field?: string;
        op?: string;
        value?: unknown;
        id?: string;
        n?: number;
      }>;
      const itemId = filters.find((f) => f.field === 'itemId')?.value;
      const before = filters.find((f) => f.field === 'createdAt')?.value as Timestamp | undefined;
      const after = filters.find((f) => f.kind === 'startAfter')?.id;
      const n = filters.find((f) => f.kind === 'limit')?.n ?? 0;
      let all = [...store.reports.entries()]
        .filter(([, r]) => r.data['itemId'] === itemId)
        .filter(([, r]) => before === undefined || (r.data['createdAt'] as Timestamp) < before)
        .sort(
          ([, a], [, b]) =>
            (b.data['createdAt'] as Timestamp).toMillis() -
            (a.data['createdAt'] as Timestamp).toMillis(),
        );
      if (after !== undefined) all = all.slice(all.findIndex(([id]) => id === after) + 1);
      return Promise.resolve({ docs: all.slice(0, n).map(([id, r]) => doc(id, r.data)) });
    },
  };
});

import { historySources } from './history-sources';
import { restockSource, stepsShown, RESTOCK_REPORTS_BATCH } from './restock-source';

const ITEM = 'itemAAAAAAAAAAAAAAA1';
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 9, 1);
const ts = (ms: number) => Timestamp.fromMillis(ms);

const report = (createdAt: number, patch: Record<string, unknown> = {}) => ({
  itemId: ITEM,
  itemName: 'Cyan ink',
  unit: 'box',
  precision: 0,
  status: 'pending',
  requestedBy: 'bobUid',
  requestedByName: 'Bob Employee',
  createdAt: ts(createdAt),
  note: 'Last box on the shelf.',
  followUpCount: 0,
  arrivalChangeCount: 0,
  receivedQuantity: 0,
  receiptCount: 0,
  updatedAt: ts(createdAt),
  version: 1,
  ...patch,
});
const step = (type: string, at: number, extra: Record<string, unknown> = {}) => ({
  type,
  actorUid: 'bobUid',
  actorName: 'Bob Employee',
  at: ts(at),
  opId: 'opAAAAAAAAAAAAAAAAA1',
  toStatus: 'pending',
  ...extra,
});

/** Report n, created n days after T0, with `steps` steps an hour apart. */
function seedReport(n: number, steps = 3, patch: Record<string, unknown> = {}) {
  const start = T0 + n * DAY;
  store.reports.set(`report${String(n).padStart(3, '0')}`, {
    data: report(start, patch),
    steps: Array.from({ length: steps }, (_, i) => [
      `${String(i + 1).padStart(4, '0')}_${i === 0 ? 'reported' : 'follow_up'}`,
      step(i === 0 ? 'reported' : 'follow_up', start + i * 3_600_000),
    ]),
  });
}

const ALL = { chip: 'all' as const, mine: null, range: null };
const RESTOCK = { ...ALL, chip: 'restock' as const };

beforeEach(() => {
  store.reports.clear();
  store.queries.length = 0;
  store.failReports = false;
});

describe('restockSource (D-137)', () => {
  it('reads reports newest first, a few at a time, and their steps only until a page of 25 fills', async () => {
    for (let n = 1; n <= 12; n += 1) seedReport(n, 3);
    const fetch = restockSource({} as never, 'c', ITEM, RESTOCK);
    const first = await fetch(null);
    // 25 steps need 9 reports of 3; their batch of 5 is read twice.
    expect(first.entries).toHaveLength(27);
    expect(first.entries.map((e) => e.at)).toEqual(
      [...first.entries.map((e) => e.at)].sort((a, b) => b - a),
    );
    expect(store.queries.filter((q) => q === 'reports')).toHaveLength(2);
    expect(store.queries.filter((q) => q.startsWith('steps:'))).toHaveLength(9);
    expect(first.cursor).not.toBeNull();
    const second = await fetch(first.cursor);
    expect(second.entries).toHaveLength(9);
    expect(second.cursor).toBeNull();
    expect(RESTOCK_REPORTS_BATCH).toBe(5);
  });

  it('an item never reported: one read, nothing shown, no more', async () => {
    const page = await restockSource({} as never, 'c', ITEM, ALL)(null);
    expect(page).toEqual({ entries: [], cursor: null });
    expect(store.queries).toEqual(['reports']);
  });

  it("another item's reports never show", async () => {
    seedReport(1, 2, { itemId: 'itemBBBBBBBBBBBBBBB1' });
    const page = await restockSource({} as never, 'c', ITEM, RESTOCK)(null);
    expect(page.entries).toEqual([]);
  });

  it('never carries the note into an entry', async () => {
    seedReport(1, 2);
    const page = await restockSource({} as never, 'c', ITEM, RESTOCK)(null);
    expect(page.entries).toHaveLength(2);
    expect(JSON.stringify(page.entries)).not.toContain('Last box on the shelf.');
  });

  it('a date range: only reports created before its end are read, and reading stops before its start', async () => {
    for (let n = 1; n <= 10; n += 1) seedReport(n, 2);
    const range = { from: T0 + 5 * DAY, to: T0 + 7 * DAY };
    const page = await restockSource({} as never, 'c', ITEM, { ...RESTOCK, range })(null);
    expect(page.entries.map((e) => e.at)).toEqual([
      T0 + 6 * DAY + 3_600_000,
      T0 + 6 * DAY,
      T0 + 5 * DAY + 3_600_000,
      T0 + 5 * DAY,
    ]);
    // Report 4 is wholly before the range: read once, then nothing older.
    expect(store.queries.filter((q) => q.startsWith('steps:'))).toEqual([
      'steps:report006',
      'steps:report005',
      'steps:report004',
    ]);
    expect(page.cursor).toBeNull();
  });
});

describe('stepsShown (D-137)', () => {
  const steps = [
    { id: '0001_reported', step: step('reported', T0, { quantity: 6 }) },
    { id: '0002_ordered', step: step('ordered', T0 + 1, { actorUid: 'alice', quantity: 8 }) },
    { id: '0003_received_partial', step: step('received_partial', T0 + 2, { quantity: 3 }) },
    { id: '0004_received_complete', step: step('received_complete', T0 + 3, { quantity: 0 }) },
  ] as never;

  it('newest first, keyed by report and step', () => {
    const shown = stepsShown('r1', { unit: 'box', precision: 0 }, steps, {
      chip: 'restock',
      mine: null,
      range: null,
    });
    expect(shown.map((s) => s.key)).toEqual([
      'restock:r1:0004_received_complete',
      'restock:r1:0003_received_partial',
      'restock:r1:0002_ordered',
      'restock:r1:0001_reported',
    ]);
  });

  it('under All a delivery with a quantity is left out (its movement says it); a close at 0 stays', () => {
    const shown = stepsShown('r1', { unit: 'box', precision: 0 }, steps, ALL);
    expect(shown.map((s) => s.step.type)).toEqual(['received_complete', 'ordered', 'reported']);
  });

  it('"Only mine" keeps the person\'s own steps', () => {
    const shown = stepsShown('r1', { unit: 'box', precision: 0 }, steps, {
      ...RESTOCK,
      mine: 'alice',
    });
    expect(shown.map((s) => s.step.type)).toEqual(['ordered']);
  });
});

describe('a failed restock read (its index still building, say) (D-137)', () => {
  it('All carries on without the steps; the Restock chip shows the failure', async () => {
    store.failReports = true;
    const all = historySources({} as never, 'c', ITEM, false, ALL);
    const pages = await Promise.all(all.map((fetch) => fetch(null)));
    expect(pages.map((p) => p.entries)).toEqual([[], []]);
    const [restockOnly] = historySources({} as never, 'c', ITEM, false, RESTOCK);
    await expect(restockOnly?.(null)).rejects.toMatchObject({ code: 'failed-precondition' });
  });
});
