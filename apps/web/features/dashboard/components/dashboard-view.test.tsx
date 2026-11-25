import type { GetEntitlementResult, ItemCountKind } from '@pilotbin/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';
import type { RecentMovement } from '../queries/dashboard-queries';

const api = vi.hoisted(() => ({
  countItems: vi.fn<(companyId: string, kind: ItemCountKind) => Promise<number>>(),
  countIncoming: vi.fn<(companyId: string) => Promise<number>>(),
  recentActivity: vi.fn<(companyId: string) => Promise<RecentMovement[]>>(),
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
import { ANNOUNCE_GATHER_MS, DASHBOARD_MESSAGES, DashboardView } from './dashboard-view';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const COUNTS: Record<ItemCountKind, number> = { active: 12, low: 3, out: 1 };
/** Items on order (D-208). */
const INCOMING = 2;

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
  api.countIncoming.mockReset();
  api.countIncoming.mockResolvedValue(INCOMING);
  api.recentActivity.mockReset();
  api.recentActivity.mockResolvedValue([]);
  api.countItems.mockImplementation((_c, kind) => Promise.resolve(COUNTS[kind]));
});

describe('the overview card: stock counts (FR-DASH-01, D-116, D-127)', () => {
  it('each a link named by its number and words, opening the matching Items list', async () => {
    const { container } = renderView('employee');
    await settle();
    expect(href('12 Active items')).toBe(`/c/items?company=${C}`);
    expect(href('3 Low-stock items')).toBe(`/c/items?show=low&company=${C}`);
    expect(href('1 Out-of-stock item')).toBe(`/c/items?show=out&company=${C}`);
    // D-208: what managers ordered, opening Restock's On order tab.
    expect(href('2 Incoming items')).toBe(`/c/items/restock?tab=on-order&company=${C}`);
    expect(api.countIncoming.mock.calls).toEqual([[C]]);
    // A 44 px target at least.
    expect(screen.getByRole('link', { name: '12 Active items' }).className).toMatch(/min-h-11/);
    expect(api.countItems.mock.calls.map(([, kind]) => kind).sort()).toEqual([
      'active',
      'low',
      'out',
    ]);
    await expectNoAxeViolations(container);
  });

  it('the one dark card: its heading and four counts, two by two on a phone (D-208), nothing else', async () => {
    renderView('manager');
    await settle();
    const stock = screen.getByRole('region', { name: 'Stock' });
    expect(stock.className).toContain('bg-hero');
    // Beside a taller To do on desktop it keeps its own height: no empty middle (D-148).
    expect(stock.className).toMatch(/\blg:self-start\b/);
    expect(stock.className).not.toMatch(/\bjustify-between\b/);
    const counts = within(stock).getAllByRole('link');
    expect(counts).toHaveLength(4);
    expect(within(stock).getByRole('list').className).toMatch(
      /\bgrid-cols-2\b.*\bsm:grid-cols-4\b/,
    );
    // A line between neighbours in a row: the third count starts the phone's second row.
    const cells = within(stock).getAllByRole('listitem');
    expect(cells.map((cell) => /(^| )border-l( |$)/.test(cell.className))).toEqual([
      false,
      true,
      false,
      true,
    ]);
    expect(cells[2]?.className).toMatch(/\bsm:border-l\b/);
    // The heading row, then the counts: no headline between them (D-148).
    expect(Array.from(stock.children, (child) => child.tagName)).toEqual(['DIV', 'UL']);
    expect(stock.textContent).toBe(
      'TodayStock12 Active items3 Low-stock items1 Out-of-stock item2 Incoming items',
    );
  });

  it('no "N things need you" line (D-148), and no To do or Running low (D-195)', async () => {
    renderView('manager');
    await settle();
    const stock = within(screen.getByRole('region', { name: 'Stock' }));
    expect(stock.queryByText(/needs? you|caught up/i)).toBeNull();
    expect(stock.getAllByRole('link')).toHaveLength(4);
    expect(screen.queryByRole('heading', { name: 'To do' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Running low' })).toBeNull();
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
    expect(api.recentActivity).toHaveBeenCalledTimes(2);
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
    await comeBack();
    expect(live().textContent).toBe('');
    await gathered();
    expect(live().textContent).toBe('4 Low-stock items. 2 Out-of-stock items.');
  });

  it('a re-read keeps the number on show until its answer arrives', async () => {
    renderView('employee');
    await settle();
    api.countItems.mockReturnValue(new Promise(() => undefined));
    await comeBack();
    expect(screen.getByRole('link', { name: '12 Active items' })).toBeTruthy();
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
