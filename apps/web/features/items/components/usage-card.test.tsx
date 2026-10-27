import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

/** The Usage card (D-101): three sum aggregations, the table, the notes. */
const state = vi.hoisted(() => ({
  queries: [] as Array<{ where: unknown[] }>,
  sums: [] as unknown[],
  results: [] as Array<Record<string, number>>,
  fail: false,
}));

vi.mock('../../../lib/firebase/client', () => ({ getDb: () => ({}) }));
vi.mock('firebase/firestore', () => ({
  collection: () => 'movements',
  where: (field: string, op: string, value: unknown) => ({ field, op, value }),
  query: (_c: unknown, ...where: unknown[]) => ({ where }),
  sum: (field: string) => `sum(${field})`,
  Timestamp: { fromMillis: (ms: number) => ({ ms }) },
  getAggregateFromServer: (q: { where: unknown[] }, sums: unknown) => {
    state.queries.push(q);
    state.sums.push(sums);
    if (state.fail) return Promise.reject(new Error('offline'));
    const result = state.results[state.queries.length - 1] ?? {};
    return Promise.resolve({ data: () => result });
  },
}));

import { USAGE_MESSAGES, UsageCard } from './usage-card';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ITEM = 'itemAAAAAAAAAAAAAAA1';
const ts = (ms: number) => ({ toMillis: () => ms, seconds: ms / 1000, nanoseconds: 0 });
const CREATED = Date.UTC(2026, 0, 5);
const item = (extra: Record<string, unknown> = {}) =>
  ({
    unit: 'box',
    precision: 1,
    quantity: 10,
    createdAt: ts(CREATED),
    usageFrom: ts(CREATED),
    ...extra,
  }) as never;
const renderCard = async (extra: Record<string, unknown> = {}) => {
  const view = render(
    <main>
      <UsageCard companyId={C} itemId={ITEM} item={item(extra)} timeZone="America/Toronto" />
    </main>,
  );
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return view;
};
const cell = (row: string, column: number) =>
  within(screen.getByRole('row', { name: new RegExp(`^${row}`) })).getAllByRole('cell')[column]
    ?.textContent;

beforeEach(() => {
  state.queries = [];
  state.sums = [];
  state.results = [
    { used: 3.5, received: 5, countedLower: 0, countedHigher: 0 },
    { used: 0, received: 0, countedLower: 0, countedHigher: 0 },
    { used: 12.30000000001, received: 20, countedLower: 0, countedHigher: 0 },
  ];
  state.fail = false;
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 9, 25, 16) });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('UsageCard', () => {
  it('Used and Received for this month, last month and this year, at the item’s decimals', async () => {
    const { container } = await renderCard();
    expect(
      within(screen.getByRole('table'))
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['This month', 'Last month', 'This year']);
    expect([cell('Used', 0), cell('Used', 1), cell('Used', 2)]).toEqual([
      '3.5 box',
      '0 box',
      '12.3 box',
    ]);
    expect([cell('Received', 0), cell('Received', 2)]).toEqual(['5 box', '20 box']);
    // No "counted lower/higher" rows (owner, option 1).
    expect(screen.getAllByRole('row')).toHaveLength(3);
    await expectNoAxeViolations(container);
  });

  it('totals are shown at the item’s decimals, not as summed', async () => {
    state.results = [{ used: 3.50004, received: 0, countedLower: 0, countedHigher: 0 }];
    await renderCard();
    expect(cell('Used', 0)).toBe('3.5 box');
  });

  it('three aggregations, one per period, at the company’s month starts; all four sums each', async () => {
    await renderCard();
    const bounds = state.queries.map((q) =>
      (q.where as Array<{ field: string; op: string; value: { ms?: number } | string }>).map(
        (w) => [
          w.field,
          w.op,
          typeof w.value === 'object' ? new Date(w.value.ms ?? 0).toISOString() : w.value,
        ],
      ),
    );
    expect(bounds).toEqual([
      [
        ['itemId', '==', ITEM],
        ['usage.at', '>=', '2026-10-01T04:00:00.000Z'],
        ['usage.at', '<', '2026-11-01T04:00:00.000Z'],
      ],
      [
        ['itemId', '==', ITEM],
        ['usage.at', '>=', '2026-09-01T04:00:00.000Z'],
        ['usage.at', '<', '2026-10-01T04:00:00.000Z'],
      ],
      [
        ['itemId', '==', ITEM],
        ['usage.at', '>=', '2026-01-01T05:00:00.000Z'],
        ['usage.at', '<', '2027-01-01T05:00:00.000Z'],
      ],
    ]);
    for (const sums of state.sums) {
      expect(sums).toEqual({
        used: 'sum(usage.used)',
        received: 'sum(usage.received)',
        countedLower: 'sum(usage.countedLower)',
        countedHigher: 'sum(usage.countedHigher)',
      });
    }
  });

  it('always says earlier months can change; no "from" note for an item usage counted from the start', async () => {
    await renderCard();
    expect(screen.getByText(USAGE_MESSAGES.corrections)).toBeTruthy();
    expect(screen.queryByText(/Usage counts changes from/)).toBeNull();
  });

  it('an older item says from when usage counts; one untouched since says the next change', async () => {
    const view = await renderCard({ usageFrom: ts(Date.UTC(2026, 9, 26, 15)) });
    expect(screen.getByText('Usage counts changes from Mon 26 Oct.')).toBeTruthy();
    view.unmount();
    await renderCard({ usageFrom: undefined });
    expect(screen.getByText(USAGE_MESSAGES.notYet)).toBeTruthy();
  });

  it('a failed read offers to try again', async () => {
    state.fail = true;
    await renderCard();
    expect(screen.getByRole('alert').textContent).toBe(USAGE_MESSAGES.failed);
    state.fail = false;
    state.queries = [];
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(state.queries).toHaveLength(3);
    expect(cell('Used', 0)).toBe('3.5 box');
  });

  it('a stock change on the page reads the totals again', async () => {
    const view = await renderCard();
    expect(state.queries).toHaveLength(3);
    view.rerender(
      <main>
        <UsageCard
          companyId={C}
          itemId={ITEM}
          item={item({ quantity: 7 })}
          timeZone="America/Toronto"
        />
      </main>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(state.queries).toHaveLength(6);
  });
});

describe('of which counted (D-109)', () => {
  const rowNames = () => screen.getAllByRole('row').map((r) => r.querySelector('th')?.textContent);

  it('no counted part anywhere: no extra rows', async () => {
    await renderCard();
    expect(rowNames()).toEqual(['This month', 'Used', 'Received']);
  });

  it('under Used and under Received, inside the totals, only in the periods that have one', async () => {
    state.results = [
      // This month: an answer counted 2 lower (inside Used 3.5), another 1 higher (inside Received 5).
      { used: 3.5, received: 5, countedLower: 2, countedHigher: 1 },
      // Last month: an answer counted 0.5 lower only.
      { used: 4, received: 0, countedLower: 0.5, countedHigher: 0 },
      { used: 12.5, received: 20, countedLower: 2.5, countedHigher: 1 },
    ];
    const { container } = await renderCard();
    expect(rowNames()).toEqual([
      'This month',
      'Used',
      'of which counted',
      'Received',
      'of which counted',
    ]);
    const rows = screen.getAllByRole('row');
    const cells = (i: number) =>
      within(rows[i] as HTMLElement)
        .getAllByRole('cell')
        .map((c) => c.textContent);
    // The totals are as read: the counted parts are not added to them.
    expect(cells(1)).toEqual(['3.5 box', '4 box', '12.5 box']);
    expect(cells(2)).toEqual(['2 box', '0.5 box', '2.5 box']);
    expect(cells(3)).toEqual(['5 box', '0 box', '20 box']);
    // Last month had nothing counted higher: said as "none" to a screen reader, nothing shown.
    expect(cells(4)).toEqual(['1 box', 'none', '1 box']);
    expect(
      within(rows[4] as HTMLElement)
        .getAllByRole('cell')[1]
        ?.querySelector('.sr-only'),
    ).not.toBeNull();
    // The same three queries, each with the four sums (no extra query).
    expect(state.queries).toHaveLength(3);
    expect(screen.getByText(USAGE_MESSAGES.corrections)).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('only the side that has one: a counted part under Received alone', async () => {
    state.results = [
      { used: 1, received: 3, countedLower: 0, countedHigher: 3 },
      { used: 0, received: 0, countedLower: 0, countedHigher: 0 },
      { used: 1, received: 3, countedLower: 0, countedHigher: 3 },
    ];
    await renderCard();
    expect(rowNames()).toEqual(['This month', 'Used', 'Received', 'of which counted']);
  });
});
