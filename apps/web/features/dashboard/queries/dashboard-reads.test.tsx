import {
  ITEM_COUNT_KINDS,
  OUT_EXCLUDED,
  RECENT_MOVEMENTS_SIZE,
  itemCountWhere,
  itemQuerySpecs,
} from '@pilotbin/shared';
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
  useCompanyHeader: () => ({ name: 'Harbour Lights', timeZone: 'UTC', currency: 'CAD' }),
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
import { DASHBOARD_QUERIES } from './dashboard-queries';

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
  // 16 November 2026 (UTC): This month is 1–16 November, the 16 days before all in October.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.UTC(2026, 10, 16, 12));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the dashboard read budget (D-116)', () => {
  it.each(['employee', 'manager'] as const)(
    'as %s: exactly the documented queries, each bounded, none twice',
    async (role) => {
      await load(role);
      expect(fs.reads).toHaveLength(DASHBOARD_QUERIES[role]);
      for (const read of fs.reads) {
        expect(read.path.startsWith(`companies/${C}/`)).toBe(true);
        // No listener and no document read (here the lists are empty, so no item names are
        // read) but an employee's own thank-you (D-201); a list always has a small limit.
        if (read.kind === 'doc') {
          expect(role).toBe('employee');
          expect(read.path).toBe(`companies/${C}/thanks/bobUid`);
        } else {
          expect(['count', 'sum', 'list']).toContain(read.kind);
        }
        // A period's month documents are bounded by the items used in it (D-195), not a limit.
        if (read.kind === 'list' && !read.path.endsWith('/usageMonths')) {
          expect(read.limit).not.toBeNull();
          expect(read.limit ?? Infinity).toBeLessThanOrEqual(11);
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
    // D-195: no To confirm sums on Home any more (the bell reads them), and nothing of costs.
    expect(fs.reads.filter((r) => r.kind === 'sum')).toEqual([]);
    expect(fs.reads.some((r) => r.path.endsWith('/usageMonths'))).toBe(false);
  });

  it('a manager adds This month’s cost card: its month documents, and the 16 days before (D-195)', async () => {
    await load('manager');
    const costs = fs.reads.filter((r) => r.path === `companies/${C}/usageMonths`);
    expect(costs).toEqual([
      expect.objectContaining({ kind: 'list', where: [['month', 'in', ['2026-11']]] }),
      expect.objectContaining({ kind: 'list', where: [['month', 'in', ['2026-10']]] }),
    ]);
    // Nothing of the open requests or restock: the bell reads its own.
    expect(fs.reads.some((r) => r.path.endsWith('/confirmRequests'))).toBe(false);
  });

  it('no restock counts on the dashboard (D-126): the bell reads its own', async () => {
    await load('manager');
    expect(fs.reads.filter((r) => r.path.endsWith('/purchaseRequests'))).toEqual([]);
  });

  it.each(['employee', 'manager'] as const)(
    'as %s: recent activity, 10 at most, newest first (no low-stock list since D-195)',
    async (role) => {
      await load(role);
      const lists = fs.reads.filter(
        (r) =>
          r.kind === 'list' &&
          !r.path.endsWith('/usageMonths') &&
          !r.path.endsWith('/leaderboard') &&
          !r.path.endsWith('/thanks'),
      );
      expect(lists).toEqual([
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
      expect(RECENT_MOVEMENTS_SIZE).toBe(10);
      // Names come from the movements: the member list is never read.
      expect(fs.reads.some((r) => r.path.includes('/members'))).toBe(false);
    },
  );

  it.each(['employee', 'manager'] as const)(
    "as %s: the leaderboard's reads (D-201), in the company's month",
    async (role) => {
      await load(role);
      const board = fs.reads.filter((r) => r.path === `companies/${C}/leaderboard`);
      const top = { kind: 'list', path: `companies/${C}/leaderboard` };
      expect(board).toEqual([
        {
          ...top,
          where: [['month', '==', '2026-11']],
          limit: 10,
          order: [
            ['points', 'desc'],
            ['lastPointAt', 'asc'],
          ],
        },
        {
          ...top,
          where: [['month', '==', '2026-10']],
          limit: 1,
          order: [
            ['points', 'desc'],
            ['lastPointAt', 'asc'],
          ],
        },
        {
          ...top,
          where: [['prevMonth', '==', '2026-10']],
          limit: 1,
          order: [
            ['prevPoints', 'desc'],
            ['prevLastPointAt', 'asc'],
          ],
        },
        ...(role === 'employee'
          ? [{ ...top, where: [['uid', '==', 'bobUid']], limit: 1, order: [] }]
          : []),
      ]);
      const thanks = fs.reads.filter((r) => r.path.startsWith(`companies/${C}/thanks`));
      expect(thanks).toEqual(
        role === 'manager'
          ? [
              {
                kind: 'list',
                path: `companies/${C}/thanks`,
                where: [['month', '==', '2026-10']],
                limit: 1,
                order: [],
              },
            ]
          : [{ kind: 'doc', path: `companies/${C}/thanks/bobUid`, where: [], limit: null }],
      );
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
