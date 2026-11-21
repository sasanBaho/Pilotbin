import {
  usageMonthKey,
  type GetEntitlementResult,
  type ItemCountKind,
  type StockMovementDoc,
} from '@pilotbin/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';
import { LEADERBOARD_MESSAGES } from '../../leaderboard/leaderboard-messages';
import type { RecentMovement } from '../queries/dashboard-queries';

/**
 * The dashboard's recent activity (FR-DASH-03, D-117): rows, links, the empty state, and History's
 * words from what each movement stores. (The low-stock list left Home in D-195.)
 */
const api = vi.hoisted(() => ({
  countItems: vi.fn<(companyId: string, kind: ItemCountKind) => Promise<number>>(),
  recentActivity: vi.fn<(companyId: string) => Promise<RecentMovement[]>>(),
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
vi.mock('../../auth/auth-provider', () => ({
  useAuth: () => ({ status: 'signed_in', user: { uid: 'bobUid' }, emailVerified: true }),
}));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Harbour Lights', timeZone: 'UTC' }),
}));

import { DashboardView } from './dashboard-view';
import { fromTo, RECENT_MESSAGES } from './recent-activity';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ts = (ms: number) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000), nanoseconds: 0 });

const TAPE = 'tapeAAAAAAAAAAAAAAA1';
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
const recentList = () => screen.getByRole('group', { name: 'Recent stock changes' });

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.countItems.mockImplementation((_c, kind) =>
    Promise.resolve({ active: 20, low: 14, out: 1 }[kind]),
  );
  api.recentActivity.mockResolvedValue([]);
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
      'SSSam Staff used 3 roll of “Tape”Tape · 5 → 2 roll · 14:05−3',
      'SSomeone confirmed 4 rollTape · 4 → 4 roll · 14:050',
      'AMAlice Manager corrected an earlier change to “Tape”Tape · 2 → 4 roll · 14:05+2',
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
      LEADERBOARD_MESSAGES.title(usageMonthKey(Date.now(), 'UTC')),
      'Recent activity',
    ]);
  });
});
