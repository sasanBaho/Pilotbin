import {
  CONFIRM_REQUEST_MAX_OPEN,
  ITEM_COUNT_KINDS,
  LOW_LIST_SIZE,
  OUT_EXCLUDED,
  RECENT_MOVEMENTS_SIZE,
  itemCountWhere,
  itemQuerySpecs,
} from '@pilotbin/shared';
import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The dashboard's read budget (D-116, DATABASE_SCHEMA §7): Firestore is replaced by a recorder
 * under the real page and its real queries. The page must issue exactly the documented number of
 * queries, each an aggregation or a list with a limit, and nothing else (no listener, no
 * document read, no unbounded list).
 */
interface Recorded {
  kind: 'count' | 'sum' | 'list' | 'doc' | 'listen';
  path: string;
  where: Array<[string, string, unknown]>;
  limit: number | null;
  order?: Array<[string, string]>;
}
const fs = vi.hoisted(() => ({ reads: [] as Recorded[], listed: [] as unknown[] }));

vi.mock('../../../lib/firebase/client', () => ({ getDb: () => ({}) }));
vi.mock('../../auth/auth-provider', () => ({
  useAuth: () => ({ status: 'signed_in', user: { uid: 'bobUid' }, emailVerified: true }),
}));
// The time zone comes from the shell's own listener on the company document (shared, no read).
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Harbour Lights', timeZone: 'UTC' }),
}));
vi.mock('firebase/firestore', () => {
  interface Q {
    path: string;
    where: Array<[string, string, unknown]>;
    limit: number | null;
    order: Array<[string, string]>;
  }
  type Part = { where?: [string, string, unknown]; limit?: number; order?: [string, string] };
  const record = (kind: Recorded['kind'], q: Q) => {
    fs.reads.push({
      kind,
      path: q.path,
      where: q.where,
      limit: q.limit,
      ...(kind === 'list' ? { order: q.order } : {}),
    });
  };
  return {
    collection: (_db: unknown, ...path: string[]): Q => ({
      path: path.join('/'),
      where: [],
      limit: null,
      order: [],
    }),
    doc: (_db: unknown, ...path: string[]): Q => ({
      path: path.join('/'),
      where: [],
      limit: null,
      order: [],
    }),
    where: (field: string, op: string, value: unknown): Part => ({ where: [field, op, value] }),
    orderBy: (field: string, direction: string): Part => ({ order: [field, direction] }),
    startAfter: () => ({}),
    limit: (n: number): Part => ({ limit: n }),
    documentId: () => '__name__',
    sum: (field: string) => ({ sum: field }),
    query: (base: Q, ...parts: Part[]): Q => ({
      path: base.path,
      where: [...base.where, ...parts.flatMap((p) => (p.where === undefined ? [] : [p.where]))],
      limit: parts.reduce<number | null>((n, p) => p.limit ?? n, base.limit),
      order: [...base.order, ...parts.flatMap((p) => (p.order === undefined ? [] : [p.order]))],
    }),
    getCountFromServer: (q: Q) => {
      record('count', q);
      return Promise.resolve({ data: () => ({ count: 0 }) });
    },
    getAggregateFromServer: (q: Q) => {
      record('sum', q);
      return Promise.resolve({ data: () => ({ remaining: 0 }) });
    },
    getDocs: (q: Q) => {
      record('list', q);
      const docs = fs.listed.map((data, i) => ({ id: `req${String(i)}`, data: () => data }));
      return Promise.resolve({ docs, size: docs.length });
    },
    getDoc: (q: Q) => {
      record('doc', q);
      return Promise.resolve({ exists: () => false, data: () => undefined, get: () => undefined });
    },
    onSnapshot: (q: Q) => {
      record('listen', q);
      return () => undefined;
    },
    Timestamp: { fromMillis: (ms: number) => ({ ms }) },
  };
});

import { CompanyContext } from '../../company/company-context';
import { EntitlementContext } from '../../company/entitlement-context';
import { DashboardView, ITEM_CARDS } from '../components/dashboard-view';
import {
  DEFAULT_PARAMS,
  listParamsQuery,
  readListParams,
  toRequest,
} from '../../items/list-params';
import { DASHBOARD_QUERIES, dashboardApi } from './dashboard-queries';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const settle = () =>
  act(async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });
const load = async (role: 'manager' | 'employee') => {
  render(
    <CompanyContext value={{ companyId: C, role }}>
      <EntitlementContext value={{ entitlement: { state: 'loading' }, refresh: vi.fn() }}>
        <DashboardView />
      </EntitlementContext>
    </CompanyContext>,
  );
  await settle();
};

beforeEach(() => {
  fs.reads = [];
  fs.listed = [];
});

describe('the dashboard read budget (D-116)', () => {
  it.each(['employee', 'manager'] as const)(
    'as %s: exactly the documented queries, each bounded, none twice',
    async (role) => {
      await load(role);
      expect(fs.reads).toHaveLength(DASHBOARD_QUERIES[role]);
      for (const read of fs.reads) {
        expect(read.path.startsWith(`companies/${C}/`)).toBe(true);
        // No listener and no document read; a list always has a limit, at most the open cap.
        expect(['count', 'sum', 'list']).toContain(read.kind);
        if (read.kind === 'list') {
          expect(read.limit).not.toBeNull();
          expect(read.limit ?? Infinity).toBeLessThanOrEqual(CONFIRM_REQUEST_MAX_OPEN);
        }
      }
      const keys = fs.reads.map((r) => JSON.stringify([r.kind, r.path, r.where]));
      expect(new Set(keys).size).toBe(keys.length);
    },
  );

  it('the counts are aggregations over the items, one per card, with its list filter', async () => {
    await load('employee');
    const counts = fs.reads.filter((r) => r.kind === 'count' && r.path.endsWith('/items'));
    expect(counts.map((r) => r.where)).toEqual(
      ITEM_COUNT_KINDS.map((kind) => itemCountWhere(kind).map((w) => [w.field, w.op, w.value])),
    );
    expect(counts.every((r) => r.path === `companies/${C}/items`)).toBe(true);
    // To confirm: the banner's two sums, one per audience key, never a list.
    const sums = fs.reads.filter((r) => r.kind === 'sum');
    expect(sums.map((r) => r.where.find(([f]) => f === 'audienceKeys')?.[2])).toEqual([
      'everyone',
      'bobUid',
    ]);
  });

  it.each(['employee', 'manager'] as const)(
    'as %s: Restock is three counts on the reports, pending, ordered, overdue (D-126)',
    async (role) => {
      await load(role);
      const restock = fs.reads.filter((r) => r.path === `companies/${C}/purchaseRequests`);
      expect(restock.map((r) => [r.kind, r.where.map(([f, op]) => `${f} ${op}`)])).toEqual([
        ['count', ['status ==']],
        ['count', ['status ==']],
        ['count', ['status ==', 'overdueFrom <=']],
      ]);
      expect(restock.map((r) => r.where[0]?.[2])).toEqual(['pending', 'ordered', 'ordered']);
    },
  );

  it('a manager adds one list of the open requests, bounded by the open cap', async () => {
    await load('manager');
    const lists = fs.reads.filter((r) => r.kind === 'list' && r.path.endsWith('/confirmRequests'));
    expect(lists).toEqual([
      {
        kind: 'list',
        path: `companies/${C}/confirmRequests`,
        where: [['status', '==', 'open']],
        limit: CONFIRM_REQUEST_MAX_OPEN,
        order: [['createdAt', 'desc']],
      },
    ]);
  });

  it.each(['employee', 'manager'] as const)(
    'as %s: the low-stock list and recent activity, 10 each at most, in order',
    async (role) => {
      await load(role);
      const lists = fs.reads.filter(
        (r) => r.kind === 'list' && !r.path.endsWith('/confirmRequests'),
      );
      expect(lists).toEqual([
        {
          kind: 'list',
          path: `companies/${C}/items`,
          where: [
            ['status', '==', 'active'],
            ['lowStock', '==', true],
          ],
          limit: LOW_LIST_SIZE,
          order: [
            ['quantity', 'asc'],
            ['__name__', 'asc'],
          ],
        },
        {
          kind: 'list',
          path: `companies/${C}/stockMovements`,
          where: [],
          limit: RECENT_MOVEMENTS_SIZE,
          order: [
            ['createdAt', 'desc'],
            ['__name__', 'desc'],
          ],
        },
      ]);
      expect(LOW_LIST_SIZE).toBe(10);
      expect(RECENT_MOVEMENTS_SIZE).toBe(10);
      // Names come from the movements: the member list is never read.
      expect(fs.reads.some((r) => r.path.includes('/members'))).toBe(false);
    },
  );

  it('coming back into view costs one load again, no more', async () => {
    await load('manager');
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(fs.reads).toHaveLength(2 * DASHBOARD_QUERIES.manager);
  });
});

describe('each count is the filter of the list its card opens (D-116, D-121)', () => {
  it.each(ITEM_COUNT_KINDS)('%s', (kind) => {
    const query = listParamsQuery({ ...DEFAULT_PARAMS, show: ITEM_CARDS[kind].show });
    const request = toRequest(readListParams(new URLSearchParams(query), false));
    // Low leaves out-of-stock items out (D-121): they count only in the Out-of-stock card; the
    // Low stock list still shows them, marked Out.
    expect(itemCountWhere(kind)).toEqual(
      kind === 'low'
        ? [...(itemQuerySpecs(request)[0]?.where ?? []), OUT_EXCLUDED]
        : itemQuerySpecs(request)[0]?.where,
    );
  });
});

describe('the open requests card (D-116)', () => {
  const ts = (ms: number) => ({
    toMillis: () => ms,
    seconds: Math.floor(ms / 1000),
    nanoseconds: 0,
  });
  const open = (dueMs: number) => ({
    message: 'Please confirm quantity. Thanks!',
    scope: { kind: 'items' },
    itemCount: 1,
    remaining: 1,
    status: 'open',
    dueAt: ts(dueMs),
    createdBy: 'alice',
    createdByName: 'Alice Manager',
    createdAt: ts(1_000),
    updatedAt: ts(1_000),
  });

  it('counts every open request, and takes the soonest due date of those that parse', async () => {
    fs.listed = [open(5_000_000), open(2_000_000), { status: 'open' }, open(9_000_000)];
    await expect(dashboardApi.openRequests(C as never)).resolves.toEqual({
      count: 4,
      soonestDueMs: 2_000_000,
    });
  });

  it('none open: 0 and no date', async () => {
    await expect(dashboardApi.openRequests(C as never)).resolves.toEqual({
      count: 0,
      soonestDueMs: null,
    });
  });
});
