import type {
  AdjustStockResult,
  GetEntitlementResult,
  ItemCountKind,
  ItemDoc,
  StockMovementDoc,
} from '@pilotbin/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';
import type { ListedItem } from '../../items/queries/item-pages';
import type { OpenRequests, RecentMovement } from '../queries/dashboard-queries';

/**
 * The dashboard's low-stock list and recent activity (FR-DASH-02, FR-DASH-03, D-117): rows,
 * links, the Update dialog from a row (off in a read-only company), the empty states, and
 * History's words from what each movement stores.
 */
const api = vi.hoisted(() => ({
  countItems: vi.fn<(companyId: string, kind: ItemCountKind) => Promise<number>>(),
  itemsToConfirm: vi.fn<(companyId: string, uid: string) => Promise<number>>(),
  openRequests: vi.fn<(companyId: string) => Promise<OpenRequests>>(),
  lowStockList: vi.fn<(companyId: string) => Promise<ListedItem[]>>(),
  recentActivity: vi.fn<(companyId: string) => Promise<RecentMovement[]>>(),
  itemQuantity: vi.fn<(companyId: string, itemId: string) => Promise<number>>(),
}));
const adjust = vi.hoisted(() => vi.fn<() => Promise<AdjustStockResult>>());
vi.mock('../queries/dashboard-queries', () => ({ dashboardApi: api }));
vi.mock('../../items/api/items-client', () => ({ adjustStock: adjust }));
vi.mock('../../auth/auth-provider', () => ({
  useAuth: () => ({ status: 'signed_in', user: { uid: 'bobUid' }, emailVerified: true }),
}));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Harbour Lights', timeZone: 'UTC' }),
}));

import { DashboardView } from './dashboard-view';
import { LOW_LIST_MESSAGES } from './low-stock-list';
import { fromTo, RECENT_MESSAGES } from './recent-activity';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ts = (ms: number) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000), nanoseconds: 0 });

const listed = (id: string, fields: Partial<ItemDoc>): ListedItem => ({
  id,
  item: {
    name: 'Item',
    nameLower: 'item',
    categoryId: null,
    supplierId: null,
    locationId: null,
    custom: {},
    unit: 'box',
    precision: 0,
    quantity: 2,
    minQuantity: 5,
    lowStock: true,
    status: 'active',
    procurement: { state: 'none' },
    createdAt: ts(0),
    createdBy: 'aliceUid01',
    createdByName: 'Alice',
    updatedAt: ts(0),
    updatedBy: 'aliceUid01',
    version: 1,
    ...fields,
  },
});
const TAPE = 'tapeAAAAAAAAAAAAAAA1';
const INK = 'inkAAAAAAAAAAAAAAAA1';
const LOW = [
  listed(TAPE, { name: 'Tape', quantity: -1, minQuantity: 2 }),
  listed('glueAAAAAAAAAAAAAAA1', { name: 'Glue', quantity: 0, minQuantity: 1 }),
  listed(INK, { name: 'Cyan ink', quantity: 2, minQuantity: 5, unit: 'bottle' }),
];

const movement = (fields: Partial<StockMovementDoc>): StockMovementDoc =>
  ({
    itemId: TAPE,
    itemName: 'Tape',
    unit: 'roll',
    delta: -3,
    previousQuantity: 5,
    newQuantity: 2,
    source: { type: 'manual' },
    performedBy: 'samUid',
    performedByName: 'Sam Staff',
    createdAt: ts(Date.UTC(2026, 9, 27, 14, 5)),
    ...fields,
  }) as StockMovementDoc;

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
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
const href = (el: Element) => el.getAttribute('href')?.replace('/?', '?');
const lowList = () => screen.getByRole('list', { name: 'Low-stock items' });
const recentList = () => screen.getByRole('list', { name: 'Recent stock changes' });

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  adjust.mockReset();
  api.countItems.mockImplementation((_c, kind) =>
    Promise.resolve({ active: 20, low: 14, out: 1 }[kind]),
  );
  api.itemsToConfirm.mockResolvedValue(0);
  api.openRequests.mockResolvedValue({ count: 0, soonestDueMs: null });
  api.lowStockList.mockResolvedValue(LOW);
  api.recentActivity.mockResolvedValue([]);
});

describe('the low-stock list (FR-DASH-02, D-117)', () => {
  it('rows in the order read: name, quantity and unit, minimum, "Out" at 0 or below', async () => {
    const { container } = renderView('employee');
    await settle();
    const rows = within(lowList()).getAllByRole('listitem');
    expect(rows.map((row) => within(row).getAllByRole('link')[0]?.textContent)).toEqual([
      'TapeOut-1 of 2 box minimum',
      // At exactly 0: Out too.
      'GlueOut0 of 1 box minimum',
      // Above 0: Low.
      'Cyan inkLow2 of 5 bottle minimum',
    ]);
    // The chips (D-126): tangerine tint for Out, honey for Low, always with the word.
    expect(within(rows[0] as HTMLElement).getByText('Out').className).toContain(
      'bg-attention-tint',
    );
    expect(within(rows[2] as HTMLElement).getByText('Low').className).toContain('bg-low-bg');
    // The bar of how far below the minimum (decorative): empty when out, 40% at 2 of 5.
    const bar = (row: HTMLElement) =>
      row.querySelector<HTMLElement>('[aria-hidden="true"].bg-tint > span')?.style.width;
    expect(bar(rows[0] as HTMLElement)).toBe('0%');
    expect(bar(rows[2] as HTMLElement)).toBe('40%');
    const tape = within(rows[0] as HTMLElement).getByRole('link');
    expect(href(tape)).toBe(`/c/items/item?item=${TAPE}&company=${C}`);
    expect(tape.className).toMatch(/min-h-11/);
    expect(within(rows[2] as HTMLElement).queryByText('Out')).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('"See all" (no number, D-121): it opens Items → Low stock', async () => {
    renderView('employee');
    await settle();
    const all = screen.getByRole('link', { name: 'See all low-stock items' });
    expect(href(all)).toBe(`/c/items?show=low&company=${C}`);
  });

  it('empty: "Nothing is low right now." and no See all', async () => {
    api.lowStockList.mockResolvedValue([]);
    const { container } = renderView('employee');
    await settle();
    expect(screen.getByText(LOW_LIST_MESSAGES.empty)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^See all/ })).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('± Update opens the Update dialog for any member; the result is said, and all is re-read', async () => {
    renderView('employee');
    await settle();
    const update = screen.getByRole('button', { name: 'Update Cyan ink' });
    expect(update.className).toMatch(/min-h-11/);
    fireEvent.click(update);
    const dialog = screen.getByRole('dialog', { name: 'Update stock' });
    expect(within(dialog).getByLabelText<HTMLInputElement>('Quantity').value).toBe('2');
    adjust.mockResolvedValue({
      movementId: `mv_${'A'.repeat(20)}`,
      applied: true,
      previousQuantity: 2,
      newQuantity: 1,
      delta: -1,
      quantity: 1,
      lowStock: true,
    });
    const reads = api.lowStockList.mock.calls.length;
    fireEvent.click(within(dialog).getByRole('button', { name: 'One less' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getAllByRole('status').some((s) => s.textContent.includes('Now 1 bottle'))).toBe(
      true,
    );
    expect(api.lowStockList.mock.calls.length).toBe(reads + 1);
    expect(api.recentActivity).toHaveBeenCalledTimes(2);
  });

  it('a read-only company: Update is off, and the list says why', async () => {
    const { container } = renderView('employee', entitlement('read_only'));
    await settle();
    const update = screen.getByRole('button', { name: 'Update Tape' });
    expect(update.matches(':disabled')).toBe(true);
    const why = document.getElementById(update.getAttribute('aria-describedby') ?? '');
    expect(why?.textContent).toBe(LOW_LIST_MESSAGES.readOnly);
    fireEvent.click(update);
    expect(screen.queryByRole('dialog')).toBeNull();
    await expectNoAxeViolations(container);
  });
});

describe('recent activity (FR-DASH-03, D-117)', () => {
  it("History's words from what each movement stores: who, what, item, from and to, when", async () => {
    api.recentActivity.mockResolvedValue([
      { id: 'm1', movement: movement({}) },
      {
        id: 'm2',
        movement: movement({
          delta: 0,
          previousQuantity: 4,
          newQuantity: 4,
          performedByName: '',
          confirm: { requestId: 'reqAAAAAAAAAAAAAAAA1' },
        }),
      },
      {
        id: 'm3',
        movement: movement({
          delta: 2,
          previousQuantity: 2,
          newQuantity: 4,
          performedByName: 'Alice Manager',
          source: { type: 'correction', movementId: 'm1' },
        } as Partial<StockMovementDoc>),
      },
    ]);
    const { container } = renderView('employee');
    await settle();
    const rows = within(recentList()).getAllByRole('link');
    expect(rows.map((row) => row.textContent)).toEqual([
      'SSSam Staff used 3 roll of “Tape”Tape · 5 → 2 roll · Tue 27 Oct, 14:05−3',
      'SSomeone confirmed 4 rollTape · 4 → 4 roll · Tue 27 Oct, 14:050',
      'AMAlice Manager corrected an earlier change to “Tape”Tape · 2 → 4 roll · Tue 27 Oct, 14:05+2',
    ]);
    // The initials and the change chip repeat what the row says, so they are hidden from
    // assistive technology; the chip is tangerine for less, green for more, grey for none.
    expect(
      rows.map((row) => {
        const hidden = row.querySelectorAll('[aria-hidden="true"]');
        const chip = hidden[hidden.length - 1];
        return [
          chip?.textContent,
          chip?.className.match(/bg-(attention-tint|success-bg|tint)\b/)?.[1],
        ];
      }),
    ).toEqual([
      ['−3', 'attention-tint'],
      ['0', 'tint'],
      ['+2', 'success-bg'],
    ]);
    expect(href(rows[0] as HTMLElement)).toBe(`/c/items/item?item=${TAPE}&company=${C}`);
    // An employee: no See all (Activity is managers only).
    expect(screen.queryByRole('link', { name: RECENT_MESSAGES.seeAll })).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('a manager gets "See all in Activity"; empty says so', async () => {
    api.recentActivity.mockResolvedValue([]);
    renderView('manager');
    await settle();
    expect(screen.getByText(RECENT_MESSAGES.empty)).toBeTruthy();
    expect(href(screen.getByRole('link', { name: RECENT_MESSAGES.seeAll }))).toBe(
      `/c/activity?company=${C}`,
    );
    cleanup();
  });

  it('from and to: the starting quantity for a new item', () => {
    expect(
      fromTo(movement({ source: { type: 'initial' }, previousQuantity: 0, newQuantity: 12 })),
    ).toBe('Started at 12 roll');
  });

  it('a failed list says so quietly and Try again reads it again', async () => {
    api.recentActivity.mockRejectedValueOnce(new Error('offline'));
    renderView('employee');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Try again (Recent activity)' }));
    await settle();
    expect(api.recentActivity).toHaveBeenCalledTimes(2);
    expect(screen.getByText(RECENT_MESSAGES.empty)).toBeTruthy();
  });
});

describe('headings', () => {
  it('each section has its heading', async () => {
    renderView('manager');
    await settle();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Stock',
      'To do',
      'Running low',
      'Recent activity',
    ]);
  });
});
