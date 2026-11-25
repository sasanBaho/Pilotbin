import type { GetEntitlementResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The bell's read budget (D-118, DATABASE_SCHEMA §7.1): the real shell and pages over a Firestore
 * recorder. The shell reads the two to-confirm sums once for the page (the banner shares them),
 * a manager's one `count()` of the open requests and two restock counts (D-126), on every page,
 * Home included since D-195. So a page with the banner adds nothing of its own to the bell's, and
 * Home adds only the dashboard's own reads.
 */
interface Recorded {
  kind: 'count' | 'sum' | 'list' | 'doc' | 'listen';
  path: string;
  where: Array<[string, string, unknown]>;
  limit: number | null;
}
const fs = vi.hoisted(() => ({ reads: [] as Recorded[], listed: [] as unknown[] }));
const nav = vi.hoisted(() => ({ pathname: '/c/catalog/' }));

vi.mock('../../lib/firebase/client', () => ({ getDb: () => ({}) }));
vi.mock('next/navigation', () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../auth/auth-provider', () => ({
  useAuth: () => ({
    status: 'signed_in',
    emailVerified: true,
    user: { uid: 'bobUid', email: 'bob@example.com', displayName: 'Bob' },
  }),
}));
// The shell's own listeners (company name, memberships) and the entitlement callable aren't
// the bell's: they are the same on every page, and tested with the shell.
vi.mock('../company/queries/use-memberships', () => ({
  useMemberships: () => ({ state: 'ready', companies: [] }),
}));
vi.mock('../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Harbour Lights', timeZone: 'UTC' }),
}));
vi.mock('../members/api/members-client', () => ({
  getEntitlement: () =>
    Promise.resolve({
      accessMode: 'full',
      readOnlyReason: null,
      subscriptionStatus: 'trialing',
      trialEndsAt: Date.now(),
      showTrialBanner: false,
    } satisfies GetEntitlementResult),
  leaveCompany: vi.fn(),
}));
vi.mock('../auth/api/auth-client', () => ({ signOutUser: vi.fn() }));
vi.mock('../../lib/env', () => ({ readPublicEnv: () => ({ supportEmail: undefined }) }));
vi.mock('firebase/firestore', () => {
  interface Q {
    path: string;
    where: Array<[string, string, unknown]>;
    limit: number | null;
  }
  type Part = { where?: [string, string, unknown]; limit?: number };
  const record = (kind: Recorded['kind'], q: Q) => {
    fs.reads.push({ kind, path: q.path, where: q.where, limit: q.limit });
  };
  const base = (_db: unknown, ...path: string[]): Q => ({
    path: path.join('/'),
    where: [],
    limit: null,
  });
  return {
    collection: base,
    doc: base,
    where: (field: string, op: string, value: unknown): Part => ({ where: [field, op, value] }),
    orderBy: () => ({}),
    startAfter: () => ({}),
    limit: (n: number): Part => ({ limit: n }),
    documentId: () => '__name__',
    sum: (field: string) => ({ sum: field }),
    Timestamp: { fromMillis: (ms: number) => ({ ms }) },
    query: (q: Q, ...parts: Part[]): Q => ({
      path: q.path,
      where: [...q.where, ...parts.flatMap((p) => (p.where === undefined ? [] : [p.where]))],
      limit: parts.reduce<number | null>((n, p) => p.limit ?? n, q.limit),
    }),
    getCountFromServer: (q: Q) => {
      record('count', q);
      // Restock (D-126): 2 of each, so the manager's bell must show what it was given on Home.
      const count = q.path.endsWith('/purchaseRequests') ? 2 : 0;
      return Promise.resolve({ data: () => ({ count }) });
    },
    getAggregateFromServer: (q: Q) => {
      record('sum', q);
      return Promise.resolve({ data: () => ({ remaining: 0 }) });
    },
    getDocs: (q: Q) => {
      record('list', q);
      const docs = q.path.endsWith('/confirmRequests')
        ? fs.listed.map((data, i) => ({ id: `req${String(i)}`, data: () => data }))
        : [];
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
  };
});

import { CompanyContext } from '../company/company-context';
import { CompanyShell } from '../company/components/company-shell';
import { ConfirmBanner } from '../confirm/components/confirm-banner';
import { DashboardView } from '../dashboard/components/dashboard-view';
import { RestockView } from '../restock/components/restock-view';
import { RESTOCK_PAGE_QUERIES, RESTOCK_PAGE_SIZE } from '../restock/queries/restock-pages';
import { BELL_QUERIES } from './queries/notification-queries';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const settle = () =>
  act(async () => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  });
async function load(role: 'manager' | 'employee', pathname: string, page: ReactNode) {
  nav.pathname = pathname;
  render(
    <CompanyContext value={{ companyId: C, role }}>
      <CompanyShell>{page}</CompanyShell>
    </CompanyContext>,
  );
  await settle();
}
const summed = () =>
  fs.reads
    .filter((r) => r.kind === 'sum')
    .map((r) => [r.path, r.where.find(([f]) => f === 'audienceKeys')?.[2]]);
const counted = () =>
  fs.reads.filter((r) => r.path.endsWith('/confirmRequests') && r.kind === 'count');
const restockCounted = () => fs.reads.filter((r) => r.path.endsWith('/purchaseRequests'));

beforeEach(() => {
  fs.reads = [];
  fs.listed = [];
  // The manager has looked at Requests on this device before (D-121): the answers count runs.
  localStorage.setItem(`pilotbin.requestsSeen.bobUid.${C}`, '1000');
});

describe('the bell read budget (D-118)', () => {
  it.each(['employee', 'manager'] as const)(
    'as %s on a page that reads none of it (Catalog, Settings, an item): the bell’s own queries',
    async (role) => {
      await load(role, '/c/catalog/', <main />);
      expect(fs.reads).toHaveLength(BELL_QUERIES[role]);
      // The banner's two sums, one per audience key, and never a list.
      expect(summed()).toEqual([
        [`companies/${C}/confirmRequests`, 'everyone'],
        [`companies/${C}/confirmRequests`, 'bobUid'],
      ]);
      // A manager's one count() of every open request, never the list; and one of the requests
      // updated since they last looked (D-121).
      expect(counted()).toEqual(
        role === 'manager'
          ? [
              {
                kind: 'count',
                path: `companies/${C}/confirmRequests`,
                where: [['status', '==', 'open']],
                limit: null,
              },
              {
                kind: 'count',
                path: `companies/${C}/confirmRequests`,
                where: [['updatedAt', '>', expect.anything() as unknown]],
                limit: null,
              },
            ]
          : [],
      );
      // A manager's restock lines (D-126): pending reports and overdue orders, two count()s.
      expect(
        restockCounted().map((r) => r.where.map(([f, op, v]) => `${f}${op}${String(v)}`)),
      ).toEqual(
        role === 'manager'
          ? [['status==pending'], ['status==ordered', 'overdueFrom<=[object Object]']]
          : [],
      );
    },
  );

  it.each(['employee', 'manager'] as const)(
    'as %s on Items (the banner): the banner reads nothing of its own',
    async (role) => {
      await load(role, '/c/items/', <ConfirmBanner companyId={C} />);
      expect(fs.reads).toHaveLength(BELL_QUERIES[role]);
      expect(summed()).toHaveLength(2);
    },
  );

  it.each(['employee', 'manager'] as const)(
    'as %s on Home: the dashboard reads its own, and the bell reads what it reads everywhere (D-195)',
    async (role) => {
      await load(role, '/c/dashboard/', <DashboardView />);
      // D-208: the page's Incoming items, the On order count (status only; the bell's overdue
      // count adds overdueFrom).
      const incoming = (r: (typeof fs.reads)[number]) =>
        r.path.endsWith('/purchaseRequests') &&
        JSON.stringify(r.where) === JSON.stringify([['status', '==', 'ordered']]);
      const page = fs.reads.filter(
        (r) => r.path.endsWith('/items') || r.path.endsWith('/stockMovements') || incoming(r),
      );
      expect(fs.reads.filter(incoming)).toHaveLength(1);
      expect(fs.reads.length - page.length).toBe(BELL_QUERIES[role]);
      expect(summed()).toHaveLength(2);
      // Restock (D-126): a manager's bell reads its two on Home too, beside the page's own one.
      expect(restockCounted()).toHaveLength(role === 'manager' ? 3 : 1);
      // Nothing of the open requests is listed on Home any more: the bell counts them.
      expect(
        fs.reads.filter((r) => r.kind === 'list' && r.path.endsWith('/confirmRequests')),
      ).toEqual([]);
    },
  );

  it.each(['employee', 'manager'] as const)(
    'as %s on Items → Restock (D-128): the page’s three counts and one page; the bell takes its restock counts from them',
    async (role) => {
      await load(role, '/c/items/restock/', <RestockView />);
      // A manager's bell reads no restock counts of its own here: −2.
      expect(fs.reads).toHaveLength(
        BELL_QUERIES[role] - (role === 'manager' ? 2 : 0) + RESTOCK_PAGE_QUERIES,
      );
      const page = fs.reads.filter(
        (r) => r.kind === 'list' && r.path.endsWith('/purchaseRequests'),
      );
      expect(page.map((r) => [r.where, r.limit])).toEqual([
        [[['status', '==', 'pending']], RESTOCK_PAGE_SIZE],
      ]);
      expect(
        restockCounted()
          .filter((r) => r.kind === 'count')
          .map((r) => r.where.map(([f, op]) => `${f}${op}`).join(' ')),
      ).toEqual(['status==', 'status==', 'status== overdueFrom<=']);
      // The manager's bell shows the page's counts (2 each in this recorder).
      const bell = within(screen.getByRole('banner')).queryByRole('button', {
        name: /^Notifications/,
      });
      expect(bell?.getAttribute('aria-label') ?? null).toBe(
        role === 'manager' ? 'Notifications, 2 low-stock reports, 2 orders overdue' : null,
      );
    },
  );

  it('coming back into view: the same again, no more', async () => {
    await load('manager', '/c/catalog/', <main />);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(fs.reads).toHaveLength(2 * BELL_QUERIES.manager);
    expect(fs.reads.every((r) => r.kind === 'sum' || r.kind === 'count')).toBe(true);
  });

  it.each(['employee', 'manager'] as const)(
    'as %s, a page opened from the frame (D-206): the bell’s queries once again; a link inside a page, none',
    async (role) => {
      const shell = () => (
        <CompanyContext value={{ companyId: C, role }}>
          <CompanyShell>
            <main />
          </CompanyShell>
        </CompanyContext>
      );
      nav.pathname = '/c/items/';
      const view = render(shell());
      await settle();
      expect(fs.reads).toHaveLength(BELL_QUERIES[role]);
      // Another page by a link inside a page (an item from the list): never a page load, no read.
      nav.pathname = '/c/items/item/';
      view.rerender(shell());
      await settle();
      expect(fs.reads).toHaveLength(BELL_QUERIES[role]);
      // A page opened from the navigation reads the bell once for it, as the page load did.
      fireEvent.click(
        within(screen.getByRole('navigation', { name: 'Company' })).getByRole('link', {
          name: 'Home',
        }),
      );
      await settle();
      expect(fs.reads).toHaveLength(2 * BELL_QUERIES[role]);
      expect(fs.reads.every((r) => r.kind === 'sum' || r.kind === 'count')).toBe(true);
    },
  );
});
