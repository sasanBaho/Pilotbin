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
/** The live company switches (D-135); undefined is the defaults. */
const header = vi.hoisted(() => ({
  switches: undefined as Record<string, boolean> | undefined,
}));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Harbour Lights', timeZone: 'UTC', switches: header.switches }),
}));

import { CARD_MESSAGES } from './dashboard-card';
import { ADD_ITEM_MESSAGES } from '../../items/components/add-item-button';
import { TODO_HEADING, TODO_MESSAGES } from './todo-list';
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
  header.switches = {
    addItems: true,
    editItems: false,
    setStockLevels: true,
    addCustomFields: true,
    receiveDeliveries: true,
  };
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

describe('the overview card: stock counts (FR-DASH-01, D-116, D-127)', () => {
  it('each a link named by its number and words, opening the matching Items list', async () => {
    const { container } = renderView('employee');
    await settle();
    expect(href('12 Active items')).toBe(`/c/items?company=${C}`);
    expect(href('3 Low-stock items')).toBe(`/c/items?show=low&company=${C}`);
    expect(href('1 Out-of-stock item')).toBe(`/c/items?show=out&company=${C}`);
    // A 44 px target at least.
    expect(screen.getByRole('link', { name: '12 Active items' }).className).toMatch(/min-h-11/);
    expect(api.countItems.mock.calls.map(([, kind]) => kind).sort()).toEqual([
      'active',
      'low',
      'out',
    ]);
    await expectNoAxeViolations(container);
  });

  it('the one dark card: its heading and three counts in a row, nothing else', async () => {
    renderView('manager');
    await settle();
    const stock = screen.getByRole('region', { name: 'Stock' });
    expect(stock.className).toContain('bg-hero');
    // Beside a taller To do on desktop it keeps its own height: no empty middle (D-148).
    expect(stock.className).toMatch(/\blg:self-start\b/);
    expect(stock.className).not.toMatch(/\bjustify-between\b/);
    const counts = within(stock).getAllByRole('link');
    expect(counts).toHaveLength(3);
    expect(within(stock).getByRole('list').className).toMatch(/\bgrid-cols-3\b/);
    // The heading row, then the counts: no headline between them (D-148).
    expect(Array.from(stock.children, (child) => child.tagName)).toEqual(['DIV', 'UL']);
    expect(stock.textContent).toBe('TodayStock12 Active items3 Low-stock items1 Out-of-stock item');
  });

  // D-148: the card no longer says how many things need you, loading or loaded; To do does.
  const NEEDS_YOU = /needs? you|caught up/i;

  it('no "N things need you" line, while To do loads or once it has: the counts and To do stay', async () => {
    api.itemsToConfirm.mockReturnValue(new Promise(() => undefined));
    renderView('employee');
    await settle();
    expect(screen.getByRole('region', { name: 'Stock' }).textContent).not.toMatch(NEEDS_YOU);
    cleanup();

    // Four To do rows (out, to confirm, open requests, low), one (low), none.
    for (const { rows, toConfirm, open, out, low } of [
      { rows: 4, toConfirm: 4, open: 2, out: 1, low: 3 },
      { rows: 1, toConfirm: 0, open: 0, out: 0, low: 3 },
      { rows: 0, toConfirm: 0, open: 0, out: 0, low: 0 },
    ]) {
      api.itemsToConfirm.mockResolvedValue(toConfirm);
      api.openRequests.mockResolvedValue({
        count: open,
        soonestDueMs: open === 0 ? null : Date.now() + 3 * DAY,
      });
      api.countItems.mockImplementation((_c, kind) =>
        Promise.resolve({ active: COUNTS.active, out, low }[kind]),
      );
      renderView('manager');
      await settle();
      const stock = within(screen.getByRole('region', { name: 'Stock' }));
      expect(stock.queryByText(NEEDS_YOU)).toBeNull();
      expect(stock.getAllByRole('link')).toHaveLength(3);
      const todo = within(screen.getByRole('region', { name: TODO_HEADING }));
      if (rows === 0) expect(todo.getByText(TODO_MESSAGES.empty)).toBeTruthy();
      else expect(todo.getAllByRole('link')).toHaveLength(rows);
      cleanup();
    }
  });

  it('the dots beside low and out are decorative: the words say it', async () => {
    renderView();
    await settle();
    for (const name of ['3 Low-stock items', '1 Out-of-stock item']) {
      const dot = screen.getByRole('link', { name }).querySelector('[aria-hidden="true"]');
      expect(dot?.className).toMatch(/rounded-full/);
    }
  });

  it('loading: a placeholder, said as loading, still a link', async () => {
    api.countItems.mockReturnValue(new Promise(() => undefined));
    const { container } = renderView();
    await settle();
    expect(href('Loading Active items')).toBe(`/c/items?company=${C}`);
    expect(screen.getByRole('link', { name: 'Loading Low-stock items' })).toBeTruthy();
    expect(
      within(screen.getByRole('region', { name: 'Stock' }))
        .getAllByRole('link')
        .filter((link) => link.querySelector('.animate-pulse') !== null),
    ).toHaveLength(3);
    await expectNoAxeViolations(container);
  });

  it('a failed card says so quietly, on that card only, and Try again reads it again', async () => {
    api.countItems.mockImplementation((_c, kind) =>
      kind === 'low' ? Promise.reject(new Error('offline')) : Promise.resolve(COUNTS[kind]),
    );
    const { container } = renderView();
    await settle();
    const stock = within(screen.getByRole('region', { name: 'Stock' }));
    expect(stock.getByText(`Low-stock items: ${CARD_MESSAGES.failed}`)).toBeTruthy();
    expect(stock.queryByRole('link', { name: /Low-stock/ })).toBeNull();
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
    expect(screen.queryByText(new RegExp(CARD_MESSAGES.failed))).toBeNull();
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

  it('"Add items" off (D-135): no Add item anywhere for an employee, and the empty state says who adds them', async () => {
    api.countItems.mockResolvedValue(0);
    header.switches = {
      addItems: false,
      editItems: false,
      setStockLevels: true,
      addCustomFields: true,
      receiveDeliveries: true,
    };
    try {
      renderView('employee');
      await settle();
      expect(screen.getByText(DASHBOARD_MESSAGES.noItems)).toBeTruthy();
      expect(screen.getByText('Ask a manager to add items.')).toBeTruthy();
      expect(screen.queryAllByRole('link', { name: 'Add item' })).toEqual([]);
      cleanup();
      renderView('manager');
      await settle();
      expect(screen.getAllByRole('link', { name: 'Add item' })).toHaveLength(3);
      expect(screen.queryByText('Ask a manager to add items.')).toBeNull();
    } finally {
      header.switches = {
        addItems: true,
        editItems: false,
        setStockLevels: true,
        addCustomFields: true,
        receiveDeliveries: true,
      };
    }
  });

  it('"Add item" in the header, as on Items (D-119): the same button, off with why when read-only', async () => {
    renderView('employee');
    await settle();
    // Beside the page title, as on Items (the same component).
    const title = screen.getByRole('heading', { level: 1, name: 'Dashboard' });
    const row = title.parentElement?.parentElement as HTMLElement;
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

describe('To do (D-093, D-111, D-116, D-127)', () => {
  const todo = () => within(screen.getByRole('region', { name: TODO_HEADING }));

  it('every member: items to confirm, with the banner sums, linking to To confirm', async () => {
    renderView('employee');
    await settle();
    expect(href(/^4 items to confirm/)).toBe(`/c/items/confirm?company=${C}`);
    expect(api.itemsToConfirm).toHaveBeenCalledWith(C, 'bobUid');
  });

  it('most urgent first: out of stock (tangerine Review), then to confirm (Start), then low', async () => {
    const { container } = renderView('employee');
    await settle();
    const links = todo().getAllByRole('link');
    expect(links.map((l) => l.textContent.split(',')[0]?.trim())).toEqual([
      '1 item is out of stock',
      '4 items to confirm',
      '3 items are running low',
    ]);
    expect(href(/^1 item is out of stock/)).toBe(`/c/items?show=out&company=${C}`);
    expect(href(/^3 items are running low/)).toBe(`/c/items?show=low&company=${C}`);
    const review = within(links[0] as HTMLElement).getByText('Review');
    expect(review.className).toContain('bg-attention');
    expect(review.getAttribute('aria-hidden')).toBe('true');
    expect(within(links[1] as HTMLElement).getByText('Start').className).toContain('bg-primary');
    await expectNoAxeViolations(container);
  });

  it('a row shows only when there is something to do; nothing at all says so', async () => {
    api.countItems.mockResolvedValue(0);
    api.itemsToConfirm.mockResolvedValue(0);
    renderView('employee');
    await settle();
    expect(todo().queryAllByRole('link')).toHaveLength(0);
    expect(todo().getByText(TODO_MESSAGES.empty)).toBeTruthy();
  });

  it('a failed part fails on its own row, quietly, with Try again', async () => {
    api.itemsToConfirm.mockRejectedValue(new Error('offline'));
    renderView('employee');
    await settle();
    expect(todo().getByText(CARD_MESSAGES.failed)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    api.itemsToConfirm.mockResolvedValue(2);
    fireEvent.click(todo().getByRole('button', { name: 'Try again (Items to confirm)' }));
    await settle();
    expect(href(/^2 items to confirm/)).toBe(`/c/items/confirm?company=${C}`);
  });

  it('an employee never sees, or reads, the open requests', async () => {
    renderView('employee');
    await settle();
    expect(screen.queryByRole('link', { name: /open request/i })).toBeNull();
    expect(api.openRequests).not.toHaveBeenCalled();
  });

  it('a manager: open requests with the soonest due date, linking to Activity → Requests', async () => {
    const due = Date.now() + 3 * DAY;
    api.openRequests.mockResolvedValue({ count: 2, soonestDueMs: due });
    const { container } = renderView('manager');
    await settle();
    const link = todo().getByRole('link', { name: /^2 open requests/ });
    expect(link.getAttribute('href')?.replace('/?', '?')).toBe(
      `/c/activity?view=requests&company=${C}`,
    );
    expect(link.textContent).toContain(soonestDueText(due, Date.now(), 'UTC'));
    expect(api.openRequests).toHaveBeenCalledWith(C);
    await expectNoAxeViolations(container);
  });

  it('overdue is said in words, and none open leaves the row out', async () => {
    api.openRequests.mockResolvedValue({ count: 1, soonestDueMs: Date.now() - DAY });
    renderView('manager');
    await settle();
    expect(todo().getByRole('link', { name: /^1 open request\W+Overdue/ })).toBeTruthy();
    cleanup();
    api.openRequests.mockResolvedValue({ count: 0, soonestDueMs: null });
    renderView('manager');
    await settle();
    expect(screen.queryByRole('link', { name: /open request/i })).toBeNull();
    expect(soonestDueText(Date.UTC(2026, 9, 27), Date.UTC(2026, 9, 28), 'UTC')).toBe(
      'Overdue · was due Tue 27 Oct',
    );
    expect(soonestDueText(Date.UTC(2026, 9, 29), Date.UTC(2026, 9, 28), 'UTC')).toBe(
      'Next due Thu 29 Oct',
    );
  });
});

describe('while the switches load (D-138)', () => {
  it('an empty company: no Add item and no "Ask a manager" for an employee yet; a manager has Add item', async () => {
    api.countItems.mockResolvedValue(0);
    header.switches = undefined;
    try {
      const employee = renderView('employee');
      await settle();
      expect(screen.getByText(DASHBOARD_MESSAGES.noItems)).toBeTruthy();
      expect(screen.queryAllByRole('link', { name: 'Add item' })).toEqual([]);
      expect(screen.queryByText('Ask a manager to add items.')).toBeNull();
      employee.unmount();
      renderView('manager');
      await settle();
      expect(screen.getAllByRole('link', { name: 'Add item' })).toHaveLength(3);
    } finally {
      header.switches = {
        addItems: true,
        editItems: false,
        setStockLevels: true,
        addCustomFields: true,
        receiveDeliveries: true,
      };
    }
  });
});
