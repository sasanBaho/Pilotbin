import { beforeEach, describe, expect, it, vi } from 'vitest';

const fs = vi.hoisted(() => ({
  pages: [] as Array<Array<{ id: string; data: unknown }>>,
  queries: [] as unknown[][],
}));
vi.mock('../../../lib/firebase/client', () => ({ getDb: () => ({}) }));
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...path: string[]) => ({ path: path.join('/') }),
  documentId: () => '__name__',
  where: (...args: unknown[]) => ['where', ...args],
  orderBy: (...args: unknown[]) => ['orderBy', ...args],
  limit: (n: number) => ['limit', n],
  startAfter: (doc: unknown) => ['startAfter', doc],
  query: (...parts: unknown[]) => parts,
  getDocs: (parts: unknown[]) => {
    fs.queries.push(parts);
    const page = fs.pages.shift() ?? [];
    return Promise.resolve({ docs: page.map((d) => ({ id: d.id, data: () => d.data })) });
  },
}));

import { fetchLabelItems, LABEL_PAGE } from './use-label-items';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ts = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };
const doc = (n: number) => ({
  id: `item${String(n).padStart(16, '0')}`,
  data: {
    name: `Item ${String(n)}`,
    nameLower: `item ${String(n)}`,
    categoryId: null,
    supplierId: null,
    locationId: null,
    custom: {},
    unit: 'each',
    precision: 0,
    quantity: 1,
    minQuantity: null,
    lowStock: false,
    status: 'active',
    procurement: { state: 'none' },
    createdAt: ts,
    createdBy: 'aliceUid01',
    createdByName: 'Alice',
    updatedAt: ts,
    updatedBy: 'aliceUid01',
    version: 1,
  },
});

beforeEach(() => {
  fs.pages = [];
  fs.queries = [];
});

describe('fetchLabelItems (D-179 §5)', () => {
  it('active items by name, in pages of 500, until a short page', async () => {
    fs.pages = [
      Array.from({ length: LABEL_PAGE }, (_, i) => doc(i)),
      [doc(9000), { id: 'bad', data: { name: 'x' } }],
    ];
    const progress = vi.fn();
    const { items, capped } = await fetchLabelItems(C, progress);
    expect(items).toHaveLength(LABEL_PAGE + 1);
    expect(capped).toBe(false);
    expect(items[0]).toEqual({
      id: 'item0000000000000000',
      name: 'Item 0',
      nameLower: 'item 0',
      sku: undefined,
      categoryId: null,
    });
    expect(progress.mock.calls).toEqual([[500], [501]]);
    expect(fs.queries).toHaveLength(2);
    const [first, second] = fs.queries;
    expect(first).toContainEqual({ path: `companies/${C}/items` });
    expect(first).toContainEqual(['where', 'status', '==', 'active']);
    expect(first).toContainEqual(['orderBy', 'nameLower', 'asc']);
    expect(first).toContainEqual(['orderBy', '__name__', 'asc']);
    expect(first).toContainEqual(['limit', LABEL_PAGE]);
    expect(second?.some((part) => Array.isArray(part) && part[0] === 'startAfter')).toBe(true);
  });

  it('no items: one read', async () => {
    expect(await fetchLabelItems(C)).toEqual({ items: [], capped: false });
    expect(fs.queries).toHaveLength(1);
  });
});
