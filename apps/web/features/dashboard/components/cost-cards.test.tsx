import type { ItemCountKind, UsageMonthDoc } from '@pilotbin/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext } from '../../company/entitlement-context';
import type { CostPage, CostRow, MonthCoverage } from '../queries/cost-queries';
import type { RecentMovement } from '../queries/dashboard-queries';

/**
 * The managers' cost cards over a period (D-195; ranges 2026-11-16): the total, the change from
 * the same number of days before, daily or monthly bars with rounded totals (exact on hover, in
 * the chart's name and the table), the period remembered on this device, Custom with its checks,
 * the partial note, and Top items. Employees get neither card, and nothing of costs is read.
 */
const cost = vi.hoisted(() => ({
  monthTotals: vi.fn<(c: string, months: string[]) => Promise<number[]>>(),
  monthCoverage: vi.fn<(c: string, month: string) => Promise<MonthCoverage>>(),
  itemsByCost:
    vi.fn<(c: string, month: string, size: number, after?: unknown) => Promise<CostPage>>(),
  unpricedItems: vi.fn<(c: string, month: string) => Promise<CostRow[]>>(),
  monthDocs: vi.fn<(c: string, months: string[]) => Promise<UsageMonthDoc[]>>(),
  itemNames: vi.fn<(c: string, ids: string[]) => Promise<Map<string, string | null>>>(),
}));
vi.mock('../queries/cost-queries', () => ({ costApi: cost }));
const api = vi.hoisted(() => ({
  countItems: vi.fn<(c: string, kind: ItemCountKind) => Promise<number>>(() => Promise.resolve(3)),
  recentActivity: vi.fn<(c: string) => Promise<RecentMovement[]>>(() => Promise.resolve([])),
}));
vi.mock('../queries/dashboard-queries', () => ({ dashboardApi: api }));
// The leaderboard (D-201) has its own tests; here it reads an empty board.
vi.mock('../../leaderboard/queries/leaderboard-queries', () => ({
  leaderboardApi: {
    loadBoard: (_c: string, month: string) =>
      Promise.resolve({ month, entries: [], lastLeader: null, mine: null }),
    monthThanked: () => Promise.resolve(false),
    ownThanks: () => Promise.resolve(null),
  },
}));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Harbour Lights', timeZone: 'UTC', currency: 'CAD' }),
}));

import { DashboardView } from './dashboard-view';
import { CostCards, rangeStorageKey, STAGGER_MS } from './cost-cards';
import { COST_MESSAGES as M } from '../cost-text';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
// Monday 16 November 2026: This month is 1–16 November; the 16 days before, 16–31 October.
const NOW = Date.UTC(2026, 10, 16, 12);
const KEY = rangeStorageKey(null, C);
const NAMES: Record<string, string> = { ink: 'Cyan ink', paper: 'A4 paper', glue: 'Glue sticks' };

const doc = (itemId: string, month: string, fields: Partial<UsageMonthDoc>) =>
  ({
    itemId,
    month,
    currency: 'CAD',
    unit: 'box',
    mixedUnits: false,
    used: 0,
    received: 0,
    usedCostMinor: 0,
    receivedCostMinor: 0,
    usedUnpriced: 0,
    days: {},
    updatedAt: { toMillis: () => 0 },
    ...fields,
  }) as unknown as UsageMonthDoc;
const DOCS = [
  doc('ink', '2026-11', {
    days: { '02': { used: 2, usedCostMinor: 2500 }, '10': { used: 1, usedCostMinor: 1250 } },
  }),
  doc('paper', '2026-11', { days: { '05': { used: 4, usedCostMinor: 2000 } } }),
  doc('glue', '2026-11', { usedUnpriced: 3, days: { '06': { used: 3, usedCostMinor: 0 } } }),
  doc('ink', '2026-10', {
    days: { '10': { used: 1, usedCostMinor: 1250 }, '20': { used: 4, usedCostMinor: 5000 } },
  }),
];

const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
const renderCards = () =>
  render(
    <CompanyContext value={{ companyId: C, role: 'manager' }}>
      <CostCards companyId={C as never} currency="CAD" timeZone="UTC" nowMs={NOW} />
    </CompanyContext>,
  );
const costs = () => within(screen.getByRole('region', { name: M.title }));
const top = () => within(screen.getByRole('region', { name: M.topTitle }));
const period = () => costs().getByRole<HTMLSelectElement>('combobox', { name: M.range });

beforeEach(() => {
  localStorage.clear();
  for (const fn of Object.values(cost)) fn.mockReset();
  cost.monthDocs.mockImplementation((_c, months) =>
    Promise.resolve(DOCS.filter((d) => months.includes(d.month))),
  );
  cost.itemNames.mockImplementation((_c, ids) =>
    Promise.resolve(new Map(ids.map((id) => [id, NAMES[id] ?? null]))),
  );
  cost.monthTotals.mockImplementation((_c, months) => Promise.resolve(months.map(() => 10_000)));
  cost.monthCoverage.mockResolvedValue({ changed: 12, unpriced: 2 });
  cost.itemsByCost.mockResolvedValue({ rows: [], next: null });
  cost.unpricedItems.mockResolvedValue([]);
});

describe('Material costs over a period (D-195)', () => {
  it('opens on This month: its total, its dates, the change from the same days before', async () => {
    renderCards();
    await settle();
    expect(period().value).toBe('thisMonth');
    expect(cost.monthDocs).toHaveBeenCalledWith(C, ['2026-11']);
    expect(cost.monthDocs).toHaveBeenCalledWith(C, ['2026-10']);
    expect(costs().getByText('CA$57.50')).toBeTruthy();
    expect(costs().getByText('Nov 1, 2026 – Nov 16, 2026')).toBeTruthy();
    expect(costs().getByText('+15% vs the 16 days before (CA$50.00)')).toBeTruthy();
  });

  it('daily bars: rounded totals above, the exact one on hover and in the chart’s name; today dashed', async () => {
    const { container } = renderCards();
    await settle();
    const chart = costs().getByRole('img');
    expect(container.querySelectorAll('[data-bar]')).toHaveLength(16);
    const label = within(chart).getByText('CA$25');
    expect(label.getAttribute('title')).toBe('Mon, Nov 2: CA$25.00');
    expect(chart.getAttribute('aria-label')).toContain('Mon, Nov 2: CA$25.00');
    const bar = (key: string) => container.querySelector(`[data-bar="${key}"]`) as HTMLElement;
    expect(bar('2026-11-16').className).toContain('border-dashed');
    expect(bar('2026-11-02').className).toContain('bg-attention');
    expect(bar('2026-11-02').style.animationDelay).toBe(`${String(STAGGER_MS)}ms`);
    expect(
      costs().getByText(
        '*Amounts above the bars are rounded; hover over one for the exact amount. Today is still in progress. Amounts are in CAD.',
      ),
    ).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('the table: every day, newest first, exact', async () => {
    renderCards();
    await settle();
    fireEvent.click(costs().getByRole('button', { name: M.table }));
    const rows = within(costs().getByRole('table')).getAllByRole('row');
    expect(rows).toHaveLength(17);
    expect(rows[1]?.textContent).toBe('Nov 16, 2026*CA$0.00');
    expect(rows[15]?.textContent).toBe('Nov 2, 2026CA$25.00');
  });

  it('Last year: monthly bars from sums, top items from its latest month; remembered', async () => {
    cost.itemsByCost.mockResolvedValue({
      rows: [
        {
          itemId: 'ink',
          name: 'Cyan ink',
          month: doc('ink', '2025-12', { used: 3, usedCostMinor: 3750 }),
        },
      ],
      next: null,
    });
    renderCards();
    await settle();
    fireEvent.change(period(), { target: { value: 'lastYear' } });
    await settle();
    expect(cost.monthTotals).toHaveBeenCalledWith(
      C,
      Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, '0')}`),
    );
    expect(costs().getByText('CA$1,200.00')).toBeTruthy();
    expect(cost.itemsByCost).toHaveBeenCalledWith(C, '2025-12', 10);
    expect(top().getByText('December 2025 · 10 of 12 priced items')).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(KEY) ?? '{}')).toEqual({ kind: 'lastYear' });
  });

  it('a remembered choice is used on the next visit', async () => {
    localStorage.setItem(KEY, JSON.stringify({ kind: 'last30' }));
    renderCards();
    await settle();
    expect(period().value).toBe('last30');
    expect(costs().getByText('Oct 18, 2026 – Nov 16, 2026')).toBeTruthy();
  });

  it('Custom: two dates, checked; then that period, remembered', async () => {
    renderCards();
    await settle();
    fireEvent.change(period(), { target: { value: 'custom' } });
    fireEvent.change(costs().getByLabelText(M.from), { target: { value: '2026-11-10' } });
    fireEvent.change(costs().getByLabelText(M.to), { target: { value: '2026-11-02' } });
    fireEvent.click(costs().getByRole('button', { name: M.apply }));
    expect(costs().getByRole('alert').textContent).toMatch(/on or before/);
    fireEvent.change(costs().getByLabelText(M.to), { target: { value: '2026-11-12' } });
    fireEvent.click(costs().getByRole('button', { name: M.apply }));
    await settle();
    expect(costs().getByText('Nov 10, 2026 – Nov 12, 2026')).toBeTruthy();
    expect(costs().getByText('CA$12.50')).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(KEY) ?? '{}')).toEqual({
      kind: 'custom',
      from: '2026-11-10',
      to: '2026-11-12',
    });
  });

  it('partial: the count over the period, and Add unit costs lists them to their edit pages', async () => {
    renderCards();
    await settle();
    expect(
      costs().getByText(
        /1 of 3 items used in this period has no unit cost, so these totals are partial\./,
      ),
    ).toBeTruthy();
    fireEvent.click(costs().getByRole('button', { name: M.addCosts }));
    await settle();
    const link = costs().getByRole('link', { name: /Glue sticks/ });
    expect(link.getAttribute('href')?.replace('/?', '?')).toBe(
      `/c/items/edit?item=glue&company=${C}`,
    );
  });

  it('no costs in the period: a clear message and the link', async () => {
    cost.monthDocs.mockResolvedValue([]);
    renderCards();
    await settle();
    expect(costs().getByText(M.empty)).toBeTruthy();
    expect(costs().queryByRole('img')).toBeNull();
  });

  it('a failed read says so, with Try again', async () => {
    cost.monthDocs.mockRejectedValueOnce(new Error('offline'));
    renderCards();
    await settle();
    fireEvent.click(costs().getByRole('button', { name: /Try again \(Material costs\)/ }));
    await settle();
    expect(costs().getByRole('img')).toBeTruthy();
  });
});

describe('Top items by cost over the period (D-195)', () => {
  it('the period and how many are priced; rows with name, quantity and cost', async () => {
    renderCards();
    await settle();
    expect(top().getByText('Nov 1, 2026 – Nov 16, 2026 · 2 of 3 priced items')).toBeTruthy();
    expect(
      top()
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Cyan ink3 boxCA$37.50', 'A4 paper4 boxCA$20.00']);
    expect(cost.itemNames).toHaveBeenCalledWith(C, ['ink', 'paper']);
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
    for (const fn of Object.values(cost)) expect(fn).not.toHaveBeenCalled();
  });

  it('a manager: in the order stock, Material costs, Top items, Leaderboard, Recent activity', async () => {
    page('manager');
    await settle();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Stock',
      M.title,
      M.topTitle,
      'Leaderboard · November',
      'Recent activity',
    ]);
  });
});
