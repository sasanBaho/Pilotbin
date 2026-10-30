import type { GetEntitlementResult, ItemCountKind } from '@pilotbin/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';
import type { ListedItem } from '../../items/queries/item-pages';
import type { OpenRequests, RecentMovement } from '../queries/dashboard-queries';

const api = vi.hoisted(() => ({
  countItems: vi.fn<(companyId: string, kind: ItemCountKind) => Promise<number>>(),
  countRestock: vi.fn<(companyId: string, kind: string) => Promise<number>>(() =>
    Promise.resolve(0),
  ),
  itemsToConfirm: vi.fn<(companyId: string, uid: string) => Promise<number>>(),
  openRequests: vi.fn<(companyId: string) => Promise<OpenRequests>>(),
  lowStockList: vi.fn<(companyId: string) => Promise<ListedItem[]>>(),
  recentActivity: vi.fn<(companyId: string) => Promise<RecentMovement[]>>(),
  itemQuantity: vi.fn<(companyId: string, itemId: string) => Promise<number>>(),
}));
vi.mock('../queries/dashboard-queries', () => ({ dashboardApi: api }));
vi.mock('../../auth/auth-provider', () => ({
  useAuth: () => ({ status: 'signed_in', user: { uid: 'bobUid' }, emailVerified: true }),
}));
// The company's time zone comes from the shell's listener on the company document.
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Harbour Lights', timeZone: 'UTC' }),
}));

import { CARD_MESSAGES } from './dashboard-card';
import { ADD_ITEM_MESSAGES } from '../../items/components/add-item-button';
import { CHECKS_HEADING } from './inventory-checks';
import {
  ANNOUNCE_GATHER_MS,
  DASHBOARD_MESSAGES,
  DashboardView,
  soonestDueText,
} from './dashboard-view';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const DAY = 86_400_000;
const COUNTS: Record<ItemCountKind, number> = { active: 12, low: 3, out: 1 };

const entitlement = (accessMode: 'full' | 'read_only'): EntitlementState => ({
  state: 'ready',
  value: {
    accessMode,
    readOnlyReason: accessMode === 'read_only' ? ('trial' as const) : null,
    subscriptionStatus: 'trialing',
    trialEndsAt: Date.now(),
    showTrialBanner: false,
  } satisfies GetEntitlementResult,
});

const renderView = (role: 'manager' | 'employee' = 'manager', ent = entitlement('full')) =>
  render(
    <CompanyContext value={{ companyId: C, role }}>
      <EntitlementContext value={{ entitlement: ent, refresh: vi.fn() }}>
        <DashboardView />
      </EntitlementContext>
    </CompanyContext>,
  );
const settle = () =>
  act(async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });
const comeBack = async () => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
  await settle();
};
/** The page's polite region (the Update result has its own). */
const live = () => {
  const region = screen.getAllByRole('status').find((e) => e.classList.contains('sr-only'));
  if (region === undefined) throw new Error('no live region');
  return region;
};
/** Waits out the gathering of changes into one announcement. */
const gathered = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ANNOUNCE_GATHER_MS + 50));
  });
/** A link's address; Next's Link drops the page's trailing slash in tests. */
const href = (name: string | RegExp) =>
  screen.getByRole('link', { name }).getAttribute('href')?.replace('/?', '?');

beforeEach(() => {
  api.countItems.mockReset();
  api.itemsToConfirm.mockReset();
  api.openRequests.mockReset();
  api.lowStockList.mockReset();
  api.recentActivity.mockReset();
  api.lowStockList.mockResolvedValue([]);
  api.recentActivity.mockResolvedValue([]);
  api.countItems.mockImplementation((_c, kind) => Promise.resolve(COUNTS[kind]));
  api.itemsToConfirm.mockResolvedValue(4);
  api.openRequests.mockResolvedValue({ count: 2, soonestDueMs: Date.now() + 3 * DAY });
});

describe('the stock cards (FR-DASH-01, D-116)', () => {
  it('each a link named by its number and words, opening the matching Items list', async () => {
    const { container } = renderView('employee');
    await settle();
    expect(href('12 Active items')).toBe(`/c/items?company=${C}`);
    expect(href('3 Low-stock items')).toBe(`/c/items?show=low&company=${C}`);
    expect(href('1 Out-of-stock item')).toBe(`/c/items?show=out&company=${C}`);
    // A compact cell (D-124), and a 44 px target at least (min-h-14 is 56 px).
    expect(screen.getByRole('link', { name: '12 Active items' }).className).toMatch(/\bmin-h-14\b/);
    expect(api.countItems.mock.calls.map(([, kind]) => kind).sort()).toEqual([
      'active',
      'low',
      'out',
    ]);
    await expectNoAxeViolations(container);
  });

  it.each([
    ['4 Items to confirm', 'confirm'],
    ['2 Open requests', 'requests'],
  ])(
    '"%s": its own accent, tint and 2 px edge, with a decorative icon (D-118)',
    async (name, accent) => {
      renderView('manager');
      await settle();
      const link = screen.getByRole('link', { name: new RegExp(`^${name}`) });
      expect(link.className).toMatch(/\bborder-2\b/);
      expect(link.className).toContain(
        `border-box-${accent}-border bg-box-${accent}-bg text-box-${accent}-fg`,
      );
      const icon = link.querySelector('svg');
      expect(icon?.getAttribute('aria-hidden')).toBe('true');
      expect(icon?.getAttribute('class')).toContain(`text-box-${accent}-icon`);
    },
  );

  it.each([
    ['12 Active items', 'confirm'],
    ['3 Low-stock items', 'indigo'],
    ['1 Out-of-stock item', 'requests'],
  ])('"%s": a plain cell, its colour only in the icon tile (D-124: %s)', async (name, accent) => {
    renderView('manager');
    await settle();
    const link = screen.getByRole('link', { name });
    // No tint or edge of its own: the row's white card shows through.
    expect(link.className).not.toMatch(/\bborder|\bbg-box-/);
    const tile = link.querySelector('svg')?.parentElement;
    expect(tile?.className).toContain(`border-box-${accent}-border/40 bg-box-${accent}-bg`);
    const icon = link.querySelector('svg');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    expect(icon?.getAttribute('class')).toContain(`text-box-${accent}-icon`);
    // The number in the page's ink, the words muted.
    expect(link.querySelector('.tabular-nums')?.className).toContain('text-fg');
    expect(link.querySelector('.text-fg-muted')?.textContent).toBe(name.replace(/^\d+ /, ''));
  });

  it('the three counts are one compact row in a white card; the other boxes are cards', async () => {
    renderView('manager');
    await settle();
    const stock = within(screen.getByRole('region', { name: 'Stock' }));
    const cards = stock.getAllByRole('link');
    expect(cards).toHaveLength(3);
    for (const card of cards) {
      expect(card.className).toMatch(/\bmin-h-14\b.*\blg:flex-row\b/);
      expect(card.closest('li')?.className ?? '').not.toMatch(/col-span/);
    }
    // Three cells side by side at every width, divided, in one white card (D-124).
    expect(stock.getByRole('list').className).toMatch(
      /\bgrid-cols-3\b.*\bdivide-x\b.*\brounded-card\b.*\bborder\b.*\bbg-surface\b/,
    );
    const checks = within(screen.getByRole('region', { name: CHECKS_HEADING }));
    for (const card of checks.getAllByRole('link')) {
      expect(card.className).toMatch(/\bborder-2\b/);
      expect(card.className).not.toMatch(/\bmin-h-14\b/);
    }
  });

  it('the colour stays at 0: the words and the number say it', async () => {
    api.countItems.mockResolvedValue(0);
    renderView();
    await settle();
    const out = screen.getByRole('link', { name: '0 Out-of-stock items' });
    expect(out.querySelector('svg')?.parentElement?.className).toContain('bg-box-requests-bg');
  });

  it('loading: a placeholder, said as loading, still a link', async () => {
    api.countItems.mockReturnValue(new Promise(() => undefined));
    const { container } = renderView();
    await settle();
    expect(href('Loading Active items')).toBe(`/c/items?company=${C}`);
    expect(screen.getByRole('link', { name: 'Loading Low-stock items' })).toBeTruthy();
    expect(container.querySelectorAll('.animate-pulse')).toHaveLength(3);
    await expectNoAxeViolations(container);
  });

  it('a failed card says so quietly, on that card only, and Try again reads it again', async () => {
    api.countItems.mockImplementation((_c, kind) =>
      kind === 'low' ? Promise.reject(new Error('offline')) : Promise.resolve(COUNTS[kind]),
    );
    const { container } = renderView();
    await settle();
    expect(screen.getAllByText(CARD_MESSAGES.failed)).toHaveLength(1);
    expect(screen.queryByRole('link', { name: /Low-stock/ })).toBeNull();
    expect(screen.getByRole('link', { name: '12 Active items' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '1 Out-of-stock item' })).toBeTruthy();
    // Not an alert: nothing is shouted.
    expect(screen.queryByRole('alert')).toBeNull();
    await expectNoAxeViolations(container);

    api.countItems.mockImplementation((_c, kind) => Promise.resolve(COUNTS[kind]));
    const retry = screen.getByRole('button', { name: 'Try again (Low-stock items)' });
    expect(retry.className).toMatch(/min-h-11/);
    const before = api.countItems.mock.calls.length;
    fireEvent.click(retry);
    await settle();
    expect(api.countItems.mock.calls.slice(before).map(([, kind]) => kind)).toEqual(['low']);
    expect(screen.getByRole('link', { name: '3 Low-stock items' })).toBeTruthy();
    expect(screen.queryByText(CARD_MESSAGES.failed)).toBeNull();
  });

  it('a company with no items: zeros, and "No items yet" with Add item when it can write', async () => {
    api.countItems.mockResolvedValue(0);
    const { container } = renderView('employee');
    await settle();
    expect(screen.getByRole('link', { name: '0 Active items' })).toBeTruthy();
    expect(screen.getByText(DASHBOARD_MESSAGES.noItems)).toBeTruthy();
    // The empty state's, the header's and the phone's round one (D-119): all to Add item.
    const adds = screen.getAllByRole('link', { name: 'Add item' });
    expect(adds).toHaveLength(3);
    for (const add of adds) {
      expect(add.getAttribute('href')?.replace('/?', '?')).toBe(`/c/items/new?company=${C}`);
    }
    await expectNoAxeViolations(container);
    cleanup();
    renderView('employee', entitlement('read_only'));
    await settle();
    expect(screen.queryByText(DASHBOARD_MESSAGES.noItems)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Add item' })).toBeNull();
  });

  it('"Add item" in the header, as on Items (D-119): the same button, off with why when read-only', async () => {
    renderView('employee');
    await settle();
    // Beside the page title, as on Items (the same component).
    const title = screen.getByRole('heading', { level: 1, name: 'Dashboard' });
    const row = title.parentElement?.parentElement?.parentElement as HTMLElement;
    const [desktop, round] = within(row).getAllByRole('link', { name: 'Add item' });
    expect(round?.className).toMatch(/\bfixed\b.*\blg:hidden\b/);
    expect(desktop?.className).toMatch(/\bhidden\b.*\blg:inline-flex\b/);
    // Teal (D-124; orange before).
    expect(desktop?.className).toContain('bg-go');
    cleanup();
    const { container } = renderView('employee', entitlement('read_only'));
    await settle();
    const off = screen.getByRole('button', { name: 'Add item' });
    expect(off.matches(':disabled')).toBe(true);
    expect(document.getElementById(off.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      ADD_ITEM_MESSAGES.readOnly,
    );
    await expectNoAxeViolations(container);
  });
});

describe('re-reading and the live region', () => {
  it('reads again when the page comes back into view; only changes are announced', async () => {
    renderView('employee');
    await settle();
    expect(live().getAttribute('aria-live')).toBe('polite');
    expect(live().textContent).toBe('');
    expect(api.countItems).toHaveBeenCalledTimes(3);

    api.countItems.mockImplementation((_c, kind) =>
      Promise.resolve(kind === 'active' ? 13 : COUNTS[kind]),
    );
    await comeBack();
    expect(api.countItems).toHaveBeenCalledTimes(6);
    expect(api.itemsToConfirm).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('link', { name: '13 Active items' })).toBeTruthy();
    await gathered();
    expect(live().textContent).toBe('13 Active items.');

    // The same numbers again: nothing new to say.
    await comeBack();
    await gathered();
    expect(live().textContent).toBe('13 Active items.');
  });

  it('changes from one re-read are said together, once', async () => {
    renderView('employee');
    await settle();
    api.countItems.mockImplementation((_c, kind) =>
      Promise.resolve(kind === 'out' ? 2 : kind === 'low' ? 4 : COUNTS[kind]),
    );
    api.itemsToConfirm.mockResolvedValue(0);
    await comeBack();
    expect(live().textContent).toBe('');
    await gathered();
    expect(live().textContent).toBe('4 Low-stock items. 2 Out-of-stock items. 0 Items to confirm.');
  });

  it('a re-read keeps the number on show until its answer arrives', async () => {
    renderView('employee');
    await settle();
    api.countItems.mockReturnValue(new Promise(() => undefined));
    await comeBack();
    expect(screen.getByRole('link', { name: '12 Active items' })).toBeTruthy();
  });
});

describe('inventory checks (D-093, D-111, D-116)', () => {
  it('every member: items to confirm, with the banner sums, linking to To confirm', async () => {
    renderView('employee');
    await settle();
    expect(href('4 Items to confirm')).toBe(`/c/items/confirm?company=${C}`);
    expect(api.itemsToConfirm).toHaveBeenCalledWith(C, 'bobUid');
    expect(screen.getByRole('link', { name: '4 Items to confirm' }).className).toContain(
      'bg-box-confirm-bg',
    );
  });

  it('an employee never sees, or reads, the open requests', async () => {
    renderView('employee');
    await settle();
    expect(screen.queryByRole('link', { name: /Open request/ })).toBeNull();
    expect(screen.queryByText('Open requests')).toBeNull();
    expect(api.openRequests).not.toHaveBeenCalled();
  });

  it('a manager: open requests with the soonest due date, linking to Activity → Requests', async () => {
    const due = Date.now() + 3 * DAY;
    api.openRequests.mockResolvedValue({ count: 2, soonestDueMs: due });
    const { container } = renderView('manager');
    await settle();
    const checks = within(screen.getByRole('region', { name: CHECKS_HEADING }));
    const link = checks.getByRole('link', { name: /^2 Open requests/ });
    expect(link.getAttribute('href')?.replace('/?', '?')).toBe(
      `/c/activity?view=requests&company=${C}`,
    );
    expect(link.textContent).toContain(soonestDueText(due, Date.now(), 'UTC'));
    expect(checks.getByRole('link', { name: '4 Items to confirm' })).toBeTruthy();
    expect(api.openRequests).toHaveBeenCalledWith(C);
    await expectNoAxeViolations(container);
  });

  it('none open: the number alone; overdue is said in words', async () => {
    api.openRequests.mockResolvedValue({ count: 0, soonestDueMs: null });
    renderView('manager');
    await settle();
    expect(screen.getByRole('link', { name: '0 Open requests' })).toBeTruthy();
    expect(soonestDueText(Date.UTC(2026, 9, 27), Date.UTC(2026, 9, 28), 'UTC')).toBe(
      'Overdue · was due Tue 27 Oct',
    );
    expect(soonestDueText(Date.UTC(2026, 9, 29), Date.UTC(2026, 9, 28), 'UTC')).toBe(
      'Next due Thu 29 Oct',
    );
  });
});
