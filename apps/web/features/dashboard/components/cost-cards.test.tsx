import type { ItemCountKind, UsageMonthDoc } from '@pilotbin/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext } from '../../company/entitlement-context';
import type { CostPage, CostRow, MonthCoverage } from '../queries/cost-queries';
import type { RecentMovement } from '../queries/dashboard-queries';

/**
 * The managers' cost cards (D-195 v1): Material costs (the month's total, the change, the chart
 * and its table, the partial note and "Add unit costs") and Top items by cost. Employees get
 * neither, and nothing of costs is read for them.
 */
const cost = vi.hoisted(() => ({
  monthTotals: vi.fn<(c: string, months: string[]) => Promise<number[]>>(),
  monthCoverage: vi.fn<(c: string, month: string) => Promise<MonthCoverage>>(),
  itemsByCost:
    vi.fn<(c: string, month: string, size: number, after?: unknown) => Promise<CostPage>>(),
  unpricedItems: vi.fn<(c: string, month: string) => Promise<CostRow[]>>(),
}));
vi.mock('../queries/cost-queries', () => ({ costApi: cost }));
const api = vi.hoisted(() => ({
  countItems: vi.fn<(c: string, kind: ItemCountKind) => Promise<number>>(() => Promise.resolve(3)),
  recentActivity: vi.fn<(c: string) => Promise<RecentMovement[]>>(() => Promise.resolve([])),
}));
vi.mock('../queries/dashboard-queries', () => ({ dashboardApi: api }));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Harbour Lights', timeZone: 'UTC', currency: 'CAD' }),
}));

import { DashboardView } from './dashboard-view';
import { CostCards, STAGGER_MS } from './cost-cards';
import { chartMonths, COST_MESSAGES as M } from '../cost-text';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
// 15 November 2026: the chart runs December 2025 to November 2026; October is the last full month.
const NOW = Date.UTC(2026, 10, 15, 12);
const { months } = chartMonths(NOW, 'UTC');
const TOTALS = [0, 0, 0, 0, 0, 0, 0, 0, 0, 370_000, 421_050, 120_000];
const ts = (ms: number) => ({ toMillis: () => ms, seconds: ms / 1000, nanoseconds: 0 });
const month = (itemId: string, fields: Partial<UsageMonthDoc>): UsageMonthDoc => ({
  itemId,
  month: '2026-10',
  currency: 'CAD',
  unit: 'box',
  mixedUnits: false,
  used: 18,
  received: 0,
  usedCostMinor: 22_500,
  receivedCostMinor: 0,
  usedUnpriced: 0,
  days: {},
  updatedAt: ts(0),
  ...fields,
});
const row = (id: string, name: string | null, fields: Partial<UsageMonthDoc> = {}): CostRow => ({
  itemId: id,
  name,
  month: month(id, fields),
});
const TOP = Array.from({ length: 10 }, (_, i) =>
  row(`item${String(i)}AAAAAAAAAAAAAAA`.slice(0, 20), `Item ${String(i + 1)}`, {
    usedCostMinor: 50_000 - i * 4_000,
  }),
);

const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
const renderCards = () =>
  render(
    <CompanyContext value={{ companyId: C, role: 'manager' }}>
      <CostCards companyId={C as never} currency="CAD" timeZone="UTC" nowMs={NOW} />
    </CompanyContext>,
  );
const costs = () => within(screen.getByRole('region', { name: M.title }));
const top = () => within(screen.getByRole('region', { name: M.topTitle }));

beforeEach(() => {
  for (const fn of Object.values(cost)) fn.mockReset();
  cost.monthTotals.mockResolvedValue(TOTALS);
  cost.monthCoverage.mockResolvedValue({ changed: 41, unpriced: 3 });
  cost.itemsByCost.mockResolvedValue({ rows: TOP, next: null });
  cost.unpricedItems.mockResolvedValue([row('glueAAAAAAAAAAAAAAA1', 'Glue')]);
});

describe('Material costs (D-195)', () => {
  it('opens on the last full month: its total, and the change from the month before', async () => {
    renderCards();
    await settle();
    expect(cost.monthTotals).toHaveBeenCalledWith(C, months);
    expect(cost.monthCoverage).toHaveBeenCalledWith(C, '2026-10');
    expect(costs().getByRole<HTMLSelectElement>('combobox', { name: M.month }).value).toBe(
      '2026-10',
    );
    expect(costs().getByText('CA$4,210.50')).toBeTruthy();
    expect(costs().getByText('+14% vs September (CA$3,700.00)')).toBeTruthy();
  });

  it('the chart: an accessible name with every total; the selected bar tangerine, this month dashed', async () => {
    const { container } = renderCards();
    await settle();
    const chart = costs().getByRole('img');
    expect(chart.getAttribute('aria-label')).toContain('October 2026: CA$4,210.50');
    expect(chart.getAttribute('aria-label')).toContain('November 2026 (in progress): CA$1,200.00');
    const bar = (m: string) => container.querySelector(`[data-month="${m}"]`) as HTMLElement;
    expect(bar('2026-10').className).toContain('bg-attention');
    expect(bar('2026-11').className).toContain('border-dashed');
    expect(bar('2026-09').className).toContain('bg-control-border');
    // Whole units above each bar; they grow one after another.
    expect(within(chart).getByText('CA$4,211')).toBeTruthy();
    expect(bar('2026-11').style.animationDelay).toBe(`${String(11 * STAGGER_MS)}ms`);
    expect(bar('2026-10').className).toContain('chart-grow-y');
    expect(costs().getByText('*November is still in progress. Amounts are in CAD.')).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('the table: the same 12 months, newest first; back to the chart replays it', async () => {
    renderCards();
    await settle();
    fireEvent.click(costs().getByRole('button', { name: M.table }));
    const rows = within(costs().getByRole('table')).getAllByRole('row');
    expect(rows).toHaveLength(13);
    expect(rows[1]?.textContent).toBe('November 2026*CA$1,200.00');
    expect(rows[2]?.textContent).toBe('October 2026CA$4,210.50');
    expect(costs().getByRole('button', { name: M.table }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    fireEvent.click(costs().getByRole('button', { name: M.chart }));
    expect(costs().getByRole('img')).toBeTruthy();
  });

  it('another month: its total, its counts and its top items', async () => {
    renderCards();
    await settle();
    fireEvent.change(costs().getByRole('combobox', { name: M.month }), {
      target: { value: '2026-09' },
    });
    await settle();
    expect(costs().getByText('CA$3,700.00')).toBeTruthy();
    expect(costs().getByText('New vs August (CA$0.00)')).toBeTruthy();
    expect(cost.monthCoverage).toHaveBeenLastCalledWith(C, '2026-09');
    expect(cost.itemsByCost).toHaveBeenLastCalledWith(C, '2026-09', 10);
  });

  it('partial: "3 of 41 items used in October…", and Add unit costs lists them to their edit pages', async () => {
    renderCards();
    await settle();
    expect(
      costs().getByText(
        /3 of 41 items used in October have no unit cost, so these totals are partial\./,
      ),
    ).toBeTruthy();
    const add = costs().getByRole('button', { name: M.addCosts });
    expect(add.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(add);
    await settle();
    expect(cost.unpricedItems).toHaveBeenCalledWith(C, '2026-10');
    const link = costs().getByRole('link', { name: /Glue/ });
    expect(link.getAttribute('href')?.replace('/?', '?')).toBe(
      `/c/items/edit?item=glueAAAAAAAAAAAAAAA1&company=${C}`,
    );
  });

  it('no costs in any month: a clear message and the link, no chart', async () => {
    cost.monthTotals.mockResolvedValue(Array.from({ length: 12 }, () => 0));
    cost.monthCoverage.mockResolvedValue({ changed: 0, unpriced: 0 });
    renderCards();
    await settle();
    expect(costs().getByText(M.empty)).toBeTruthy();
    expect(costs().queryByRole('img')).toBeNull();
    expect(costs().getByRole('link', { name: M.addCosts })).toBeTruthy();
  });

  it('a failed read says so on its card, with Try again', async () => {
    cost.monthTotals.mockRejectedValueOnce(new Error('offline'));
    renderCards();
    await settle();
    fireEvent.click(costs().getByRole('button', { name: /Try again/ }));
    await settle();
    expect(costs().getByRole('img')).toBeTruthy();
  });
});

describe('Top items by cost (D-195)', () => {
  it('the month and how many are priced; rows with name, quantity, cost and a bar', async () => {
    renderCards();
    await settle();
    expect(top().getByText('October 2026 · 38 of 41 priced items')).toBeTruthy();
    const items = top().getAllByRole('listitem');
    expect(items).toHaveLength(10);
    expect(items[0]?.textContent).toBe('Item 118 boxCA$500.00');
    expect(
      top().getByRole('link', { name: 'Item 1' }).getAttribute('href')?.replace('/?', '?'),
    ).toBe(`/c/items/item?item=${TOP[0]?.itemId ?? ''}&company=${C}`);
  });

  it('a phone shows 5 until "Show all 10"', async () => {
    renderCards();
    await settle();
    const items = top().getAllByRole('listitem');
    expect(items[4]?.className).not.toContain('hidden');
    expect(items[5]?.className).toContain('hidden sm:grid');
    fireEvent.click(top().getByRole('button', { name: M.showAll }));
    expect(top().getAllByRole('listitem')[5]?.className).not.toContain('hidden');
  });

  it('mixed units: no quantity; a deleted item keeps its row', async () => {
    cost.itemsByCost.mockResolvedValue({
      rows: [row('aAAAAAAAAAAAAAAAAAA1', null, { mixedUnits: true })],
      next: null,
    });
    renderCards();
    await settle();
    expect(top().getByText(M.mixedUnits)).toBeTruthy();
    expect(top().getByText(M.noName)).toBeTruthy();
  });

  it('"See every item for October" reads 20 more after the first 10', async () => {
    const next = { id: 'cursor' };
    cost.itemsByCost
      .mockResolvedValueOnce({ rows: TOP, next: next as never })
      .mockResolvedValueOnce({ rows: [row('zAAAAAAAAAAAAAAAAAA1', 'Item 11')], next: null });
    renderCards();
    await settle();
    fireEvent.click(top().getByRole('button', { name: M.seeEvery('October') }));
    await settle();
    expect(cost.itemsByCost).toHaveBeenLastCalledWith(C, '2026-10', 20, next);
    expect(top().getAllByRole('listitem')).toHaveLength(11);
    expect(top().queryByRole('button', { name: M.showMore })).toBeNull();
  });

  it('nothing priced used this month says so', async () => {
    cost.itemsByCost.mockResolvedValue({ rows: [], next: null });
    renderCards();
    await settle();
    expect(top().getByText(M.noneThisMonth)).toBeTruthy();
  });
});

describe('who sees costs (D-195)', () => {
  const page = (role: 'manager' | 'employee') =>
    render(
      <CompanyContext value={{ companyId: C, role }}>
        <EntitlementContext value={{ entitlement: { state: 'loading' }, refresh: vi.fn() }}>
          <DashboardView />
        </EntitlementContext>
      </CompanyContext>,
    );

  it('an employee: the stock box and recent activity only; nothing of costs is read', async () => {
    page('employee');
    await settle();
    expect(screen.queryByRole('region', { name: M.title })).toBeNull();
    expect(screen.queryByRole('region', { name: M.topTitle })).toBeNull();
    for (const fn of Object.values(cost)) expect(fn).not.toHaveBeenCalled();
  });

  it('a manager: in the order stock, Material costs, Top items, Recent activity', async () => {
    page('manager');
    await settle();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Stock',
      M.title,
      M.topTitle,
      'Recent activity',
    ]);
  });
});
