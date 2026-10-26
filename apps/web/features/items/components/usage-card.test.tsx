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
