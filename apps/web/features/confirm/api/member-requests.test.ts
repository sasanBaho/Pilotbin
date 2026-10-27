import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * What a member's reads ask for (D-111): every query names one audience key with
 * `array-contains`, so the rules can prove it; the item page filters on the stored
 * `confirmRequestId`, never on the document ID. Firestore is replaced by a recorder.
 */
type Filter = [string, string, unknown];
const fs = vi.hoisted(() => ({
  queries: [] as Array<{ filters: Filter[]; kind: 'docs' | 'sum' }>,
  docs: vi.fn<(filters: Filter[]) => Promise<Array<{ id: string; data: unknown }>>>(),
  sums: vi.fn<(filters: Filter[]) => Promise<number>>(),
  movement: vi.fn<() => Promise<unknown>>(),
}));

vi.mock('../../../lib/firebase/client', () => ({ getDb: () => ({}) }));
vi.mock('firebase/firestore', () => {
  const filtersOf = (q: { filters: Filter[] }) => q.filters;
  return {
    collection: () => ({ filters: [] }),
    doc: (_db: unknown, ...path: string[]) => ({ path: path.join('/') }),
    where: (field: unknown, op: string, value: unknown) => ({ where: [field, op, value] }),
    orderBy: (field: string, dir: string) => ({ orderBy: [field, dir] }),
    limit: (n: number) => ({ limit: n }),
    documentId: () => '__name__',
    sum: (field: string) => ({ sum: field }),
    query: (base: { filters: Filter[] }, ...parts: Array<{ where?: Filter }>) => ({
      filters: [...base.filters, ...parts.flatMap((p) => (p.where === undefined ? [] : [p.where]))],
    }),
    getDocs: async (q: { filters: Filter[] }) => {
      fs.queries.push({ filters: filtersOf(q), kind: 'docs' });
      const docs = await fs.docs(filtersOf(q));
      return { docs: docs.map((d) => ({ id: d.id, data: () => d.data })) };
    },
    getAggregateFromServer: async (q: { filters: Filter[] }) => {
      fs.queries.push({ filters: filtersOf(q), kind: 'sum' });
      const remaining = await fs.sums(filtersOf(q));
      return { data: () => ({ remaining }) };
    },
    getDoc: async () => {
      const data = await fs.movement();
      return { get: (field: string) => (data as Record<string, unknown>)[field] };
    },
  };
});

import { memberRequestsApi } from './member-requests';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as Parameters<
  typeof memberRequestsApi.openRequests
>[0];
const UID = 'bobUidAAAAAAAAAAAAAAAAAAAAA';
const ts = (ms: number) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000), nanoseconds: 0 });
const request = (fields: Record<string, unknown> = {}) => ({
  message: 'Please confirm quantity. Thanks!',
  scope: { kind: 'items' },
  itemCount: 2,
  remaining: 2,
  status: 'open',
  dueAt: ts(2_000),
  createdBy: 'alice',
  createdByName: 'Alice Manager',
  createdAt: ts(1_000),
  updatedAt: ts(1_000),
  ...fields,
});
const keyOf = (filters: Filter[]) => filters.find(([f]) => f === 'audienceKeys');

beforeEach(() => {
  fs.queries = [];
  fs.docs.mockReset();
  fs.sums.mockReset();
  fs.movement.mockReset();
});

describe('the banner (D-111)', () => {
  it('sum(remaining) over the open requests for "everyone" and for their uid, added', async () => {
    fs.sums.mockImplementation((filters) =>
      Promise.resolve(keyOf(filters)?.[2] === 'everyone' ? 3 : 2),
    );
    expect(await memberRequestsApi.itemsToConfirm(C, UID)).toBe(5);
    expect(fs.queries.map((q) => q.filters)).toEqual([
      [
        ['audienceKeys', 'array-contains', 'everyone'],
        ['status', '==', 'open'],
      ],
      [
        ['audienceKeys', 'array-contains', UID],
        ['status', '==', 'open'],
      ],
    ]);
  });
});

describe('the open list (D-111)', () => {
  it('both keys, merged by request ID, soonest due first; unreadable documents left out', async () => {
    fs.docs.mockImplementation((filters) =>
      Promise.resolve(
        keyOf(filters)?.[2] === 'everyone'
          ? [
              { id: 'later', data: request({ dueAt: ts(9_000) }) },
              { id: 'broken', data: { status: 'open' } },
            ]
          : [{ id: 'soon', data: request({ audience: undefined, dueAt: ts(3_000) }) }],
      ),
    );
    const entries = await memberRequestsApi.openRequests(C, UID);
    expect(entries.map((e) => e.id)).toEqual(['soon', 'later']);
    expect(fs.queries.map((q) => keyOf(q.filters)?.[2])).toEqual(['everyone', UID]);
    for (const q of fs.queries) expect(q.filters).toContainEqual(['status', '==', 'open']);
  });
});

describe("the item page's request (D-111)", () => {
  it('by the stored confirmRequestId with each key, never by document ID', async () => {
    fs.docs.mockResolvedValue([]);
    expect(await memberRequestsApi.requestForItem(C, UID, 'reqAAAAAAAAAAAAAAAA1')).toBeNull();
    expect(fs.queries.map((q) => q.filters)).toEqual([
      [
        ['confirmRequestId', '==', 'reqAAAAAAAAAAAAAAAA1'],
        ['audienceKeys', 'array-contains', 'everyone'],
      ],
      [
        ['confirmRequestId', '==', 'reqAAAAAAAAAAAAAAAA1'],
        ['audienceKeys', 'array-contains', UID],
      ],
    ]);
    expect(JSON.stringify(fs.queries)).not.toContain('__name__');
  });

  it('found with either key; a closed one, an unreadable one or a refused query is none', async () => {
    fs.docs.mockImplementation((filters) =>
      Promise.resolve(keyOf(filters)?.[2] === UID ? [{ id: 'req1', data: request() }] : []),
    );
    expect((await memberRequestsApi.requestForItem(C, UID, 'req1'))?.id).toBe('req1');
    fs.docs.mockResolvedValue([
      { id: 'req1', data: request({ status: 'done', remaining: 0, doneAt: ts(5) }) },
    ]);
    expect(await memberRequestsApi.requestForItem(C, UID, 'req1')).toBeNull();
    fs.docs.mockResolvedValue([{ id: 'req1', data: { status: 'open' } }]);
    expect(await memberRequestsApi.requestForItem(C, UID, 'req1')).toBeNull();
    fs.docs.mockRejectedValue(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    expect(await memberRequestsApi.requestForItem(C, UID, 'req1')).toBeNull();
    // One key refused, the other finds it: still found.
    fs.docs.mockImplementation((filters) =>
      keyOf(filters)?.[2] === 'everyone'
        ? Promise.reject(Object.assign(new Error('denied'), { code: 'permission-denied' }))
        : Promise.resolve([{ id: 'req1', data: request() }]),
    );
    expect((await memberRequestsApi.requestForItem(C, UID, 'req1'))?.id).toBe('req1');
  });
});

describe('whether a save answered (D-109)', () => {
  it('only a movement that records confirm.requestId', async () => {
    fs.movement.mockResolvedValue({ confirm: { requestId: 'req1' } });
    expect(await memberRequestsApi.answered(C, 'mv_AAAAAAAAAAAAAAAAAAAA')).toBe(true);
    fs.movement.mockResolvedValue({});
    expect(await memberRequestsApi.answered(C, 'mv_AAAAAAAAAAAAAAAAAAAA')).toBe(false);
  });
});
