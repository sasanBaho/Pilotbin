import type { AuditEntryDoc, StockMovementDoc } from '@pilotbin/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import type * as HistorySources from '../history/history-sources';
import type { HistoryItem } from '../history/history-sources';

/** An item's History (D-085): sources by role, states, paging, local additions; with axe. */
const ts = (ms: number) => ({ toMillis: () => ms, seconds: ms / 1000, nanoseconds: 0 });
const T = Date.UTC(2026, 9, 22, 15, 30);

const movementItem = (n: number, extra: Partial<StockMovementDoc> = {}): HistoryItem => ({
  key: `movement:m${String(n).padStart(3, '0')}`,
  kind: 'movement',
  id: `m${String(n).padStart(3, '0')}`,
  at: T - n * 60_000,
  movement: {
    itemId: 'itemAAAAAAAAAAAAAAA1',
    itemName: 'Tiramisu',
    unit: 'box',
    previousQuantity: 12,
    newQuantity: 10,
    delta: -2,
    source: { type: 'manual' },
    mode: 'delta',
    performedBy: 'bobUid',
    performedByName: 'Bob Employee',
    requestId: '00000000-0000-4000-8000-000000000001',
    createdAt: ts(T - n * 60_000),
    ...extra,
  },
});
const auditItem = (n: number): HistoryItem => ({
  key: `audit:a${String(n)}`,
  kind: 'audit',
  id: `a${String(n)}`,
  at: T - n * 60_000 + 1,
  entry: {
    action: 'item.updated',
    actorType: 'user',
    actorUid: 'sasanUid',
    actorName: 'Sasan Baho',
    targetType: 'item',
    targetId: 'itemAAAAAAAAAAAAAAA1',
    summary: 'Updated an item',
    metadata: { name: 'Tiramisu', changedFields: 'description' },
    requestId: '00000000-0000-4000-8000-000000000002',
    createdAt: ts(T - n * 60_000 + 1),
  },
});

const state = vi.hoisted(() => ({
  audit: [] as unknown[],
  movements: [] as unknown[],
  /** Restock steps (D-137), as the restock source would give them, newest first. */
  restock: [] as unknown[],
  fail: false,
  calls: [] as string[],
  plans: [] as unknown[],
  correct: vi.fn(),
  onCorrected: vi.fn(),
}));
vi.mock('../api/items-client', () => ({ correctMovement: state.correct }));
vi.mock('../../../lib/firebase/client', () => ({ getDb: () => ({}) }));
vi.mock('../history/history-sources', async (importOriginal) => {
  const real = await importOriginal<typeof HistorySources>();
  type Plan = ReturnType<typeof real.historyPlan>[number];
  /** The fake store applies a plan's filters the way Firestore would (D-100). */
  const field = (item: HistoryItem, name: string): unknown => {
    if (item.kind === 'movement') {
      if (name === 'source.type') return item.movement.source.type;
      if (name === 'createdAt') return item.at;
      return (item.movement as unknown as Record<string, unknown>)[name];
    }
    if (name === 'createdAt') return item.at;
    // Restock steps come from their own source, not from these plans (D-137).
    if (item.kind === 'restock') return undefined;
    return (item.entry as unknown as Record<string, unknown>)[name];
  };
  const matches = (item: HistoryItem, plan: Plan) =>
    plan.filters.every(([name, op, value]) => {
      if (name === 'itemId' || name === 'targetType' || name === 'targetId') return true;
      const actual = field(item, name);
      const v = (value as { toMillis?: () => number }).toMillis?.() ?? value;
      if (op === '==') return actual === v;
      if (op === 'in') return (v as unknown[]).includes(actual);
      if (op === '>=') return (actual as number) >= (v as number);
      return (actual as number) < (v as number);
    });
  const fake = (plan: Plan) => (after: number | null) => {
    const label =
      plan.source === 'audit' ? 'audit' : `movements(skipInitial=${String(plan.skipInitial)})`;
    state.calls.push(label);
    state.plans.push(plan);
    if (state.fail) return Promise.reject(new Error('offline'));
    const start = after ?? 0;
    const list = (state[plan.source] as HistoryItem[])
      .filter((item) => matches(item, plan))
      .slice(start, start + 25);
    return Promise.resolve({ entries: list, cursor: list.length === 25 ? start + 25 : null });
  };
  return {
    ...real,
    historySources: (
      _db: unknown,
      _c: string,
      itemId: string,
      isManager: boolean,
      filter: Parameters<typeof real.historyPlan>[2],
    ) => [
      ...real.historyPlan(itemId, isManager, filter).map(fake),
      // The restock source under All and Restock (D-137); its own reads are tested elsewhere.
      ...(real.showsRestock(filter.chip)
        ? [
            () => {
              state.calls.push('restock');
              return Promise.resolve({ entries: state.restock as HistoryItem[], cursor: null });
            },
          ]
        : []),
    ],
  };
});

import { HISTORY_MESSAGES, ItemHistory } from './item-history';

async function renderHistory(isManager: boolean, added: HistoryItem[] = []) {
  const result = render(
    <ItemHistory
      companyId="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      itemId="itemAAAAAAAAAAAAAAA1"
      uid="bobUid"
      isManager={isManager}
      timeZone="America/Toronto"
      added={added}
    />,
  );
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return result;
}
const history = () => screen.getByRole('region', { name: 'History' });
const entries = () =>
  within(history())
    .queryAllByRole('listitem')
    .map((li) => li.querySelector('p')?.textContent);

beforeEach(() => {
  state.audit = [];
  state.movements = [];
  state.restock = [];
  state.fail = false;
  state.calls = [];
  state.plans = [];
  // "Today" is 22 Oct in Toronto for these tests (the entries are on 22 Oct, 11:xx).
  vi.useFakeTimers({ toFake: ['Date'], now: T });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('who sees what', () => {
  it('managers: audit entries and movements, the initial movement left out', async () => {
    state.audit = [auditItem(1)];
    state.movements = [movementItem(2)];
    const { container } = await renderHistory(true);
    // All also reads the item's restock steps, every member (D-137).
    expect(state.calls.sort()).toEqual(['audit', 'movements(skipInitial=true)', 'restock']);
    expect(entries()).toEqual([
      'Sasan Baho updated the item “Tiramisu”: description',
      'Bob Employee used 2 box of “Tiramisu”',
    ]);
    expect(screen.getAllByRole('listitem')[0]?.querySelector('strong')?.textContent).toBe(
      'Sasan Baho ',
    );
    expect(screen.getAllByRole('listitem')[0]?.querySelector('time')?.textContent).toBe('11:29');
    await expectNoAxeViolations(container);
  });

  it('employees: movements only; the audit log is never asked', async () => {
    state.audit = [auditItem(1)];
    state.movements = [movementItem(2)];
    await renderHistory(false);
    expect(state.calls).toEqual(['movements(skipInitial=false)', 'restock']);
    expect(entries()).toEqual(['Bob Employee used 2 box of “Tiramisu”']);
  });
});

describe('states', () => {
  it('loading: placeholders hidden from screen readers, and a status line', () => {
    render(
      <ItemHistory
        companyId="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        itemId="itemAAAAAAAAAAAAAAA1"
        uid="bobUid"
        isManager={false}
        timeZone={null}
        added={[]}
      />,
    );
    expect(screen.getByRole('status').textContent).toBe(HISTORY_MESSAGES.loading);
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('a failed read offers to try again', async () => {
    state.fail = true;
    const { container } = await renderHistory(false);
    expect(screen.getByRole('alert').textContent).toBe(HISTORY_MESSAGES.failed);
    await expectNoAxeViolations(container);
    state.fail = false;
    state.movements = [movementItem(1)];
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(entries()).toHaveLength(1);
  });

  it('nothing yet says so', async () => {
    await renderHistory(false);
    expect(screen.getByText(HISTORY_MESSAGES.empty)).toBeTruthy();
  });
});

describe('paging', () => {
  it('"Load more" adds the next 25, announces them and focuses the first; no button at the end', async () => {
    state.movements = Array.from({ length: 30 }, (_, i) => movementItem(i + 1));
    const { container } = await renderHistory(false);
    expect(entries()).toHaveLength(25);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(entries()).toHaveLength(30);
    expect(screen.getByRole('status').textContent).toBe('Loaded 5 older entries.');
    expect(document.activeElement?.getAttribute('data-entry-key')).toBe('movement:m026');
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('after 8 pages: no more, and a note says only the latest 200 are shown', async () => {
    state.movements = Array.from({ length: 230 }, (_, i) => movementItem(i + 1));
    await renderHistory(false);
    for (let i = 0; i < 7; i += 1) {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(entries()).toHaveLength(200);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(screen.getByText(HISTORY_MESSAGES.capped)).toBeTruthy();
  });
});

describe('changes made on this page', () => {
  it('come first, without a read, and are not shown twice once read', async () => {
    state.movements = [movementItem(5)];
    const fresh = movementItem(0, { previousQuantity: 10, newQuantity: 15, delta: 5 });
    await renderHistory(false, [fresh, movementItem(5)]);
    expect(entries()).toEqual([
      'Bob Employee added 5 box to “Tiramisu”',
      'Bob Employee used 2 box of “Tiramisu”',
    ]);
  });
});

describe('the note (D-086)', () => {
  it('appears under its entry as plain text: markup is shown, never interpreted', async () => {
    const markup = '<b>bold</b> <img src=x onerror="alert(1)"> & “quotes”';
    state.movements = [movementItem(1, { note: markup }), movementItem(2)];
    const { container } = await renderHistory(false);
    const [first, second] = screen.getAllByRole('listitem');
    // The sentence, the stock line, then the note (D-100).
    const noteLine = first?.querySelectorAll('p')[2];
    // The stock line: the old and the new quantity (the 6b review); the change is the row's chip.
    expect(first?.querySelectorAll('p')[1]?.textContent).toBe('12 → 10 box');
    expect(noteLine?.textContent).toBe(`Note: ${markup}`);
    expect(first?.querySelector('b, img')).toBeNull();
    expect(second?.textContent).not.toContain('Note:');
    await expectNoAxeViolations(container);
  });
});

describe('Correct (D-091)', () => {
  const ITEM = { name: 'Tiramisu', unit: 'box', precision: 0, quantity: 10 };
  async function renderCorrectable(canCorrect: boolean) {
    const result = render(
      <ItemHistory
        companyId="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        itemId="itemAAAAAAAAAAAAAAA1"
        uid="sasanUid"
        isManager
        timeZone="America/Toronto"
        added={[]}
        canCorrect={canCorrect}
        item={ITEM}
        onCorrected={state.onCorrected}
        onEntitlementChange={vi.fn()}
      />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    return result;
  }
  const created = (): HistoryItem => ({
    key: 'audit:created',
    kind: 'audit',
    id: 'created',
    at: T - 100 * 60_000,
    entry: {
      action: 'item.created',
      actorType: 'user',
      actorUid: 'sasanUid',
      actorName: 'Sasan Baho',
      targetType: 'item',
      targetId: 'itemAAAAAAAAAAAAAAA1',
      summary: 'Added an item',
      metadata: { name: 'Tiramisu', unit: 'box', quantity: 12 },
      requestId: '00000000-0000-4000-8000-000000000003',
      createdAt: ts(T - 100 * 60_000),
    },
  });
  const dialog = () => within(screen.getByRole('dialog'));
  const correctButtons = () => screen.queryAllByRole('button', { name: /^Correct:/ });

  beforeEach(() => {
    state.correct.mockReset();
    state.onCorrected.mockReset();
  });

  it('managers who can write get Correct on stock changes and on "added the item"; others don’t', async () => {
    state.audit = [created()];
    state.movements = [movementItem(1)];
    const manager = await renderCorrectable(true);
    expect(correctButtons().map((b) => b.getAttribute('aria-label'))).toEqual([
      'Correct: Bob Employee used 2 box of “Tiramisu”',
      'Correct: Sasan Baho added the item “Tiramisu” (12 box)',
    ]);
    await expectNoAxeViolations(manager.container);
    manager.unmount();
    await renderCorrectable(false);
    expect(correctButtons()).toEqual([]);
  });

  it('a corrected change is tagged "Corrected" and offers no second correction; corrections offer none', async () => {
    state.movements = [
      movementItem(1, {
        source: { type: 'correction', refId: 'm002' },
        correctsMovementId: 'm002',
        mode: undefined,
        performedByName: 'Sasan Baho',
        previousQuantity: 10,
        newQuantity: 11,
        delta: 1,
        note: 'Recounted',
      }),
      movementItem(2),
    ];
    await renderCorrectable(true);
    const [fix, original] = screen.getAllByRole('listitem');
    expect(fix?.querySelector('p')?.textContent).toBe(
      'Sasan Baho corrected Bob Employee’s change from Thu 22 Oct, 11:28: used 2 box → used 1 box',
    );
    expect(within(original as HTMLElement).getByText('Corrected')).toBeTruthy();
    expect(correctButtons()).toEqual([]);
  });

  it('the dialog: the original, what it should have been, the live line, the note required', async () => {
    state.movements = [movementItem(1)]; // used 2, 12 → 10
    state.correct.mockResolvedValue({
      movementId: 'corr_m001',
      applied: true,
      previousQuantity: 10,
      newQuantity: 11,
      delta: 1,
      quantity: 11,
      lowStock: false,
    });
    await renderCorrectable(true);
    fireEvent.click(correctButtons()[0] as HTMLElement);
    expect(dialog().getByRole('heading', { name: 'Correct a change' })).toBeTruthy();
    expect(dialog().getByText('used 2 box of “Tiramisu”')).toBeTruthy();
    expect(dialog().getByText('12 → 10 box')).toBeTruthy();
    expect(dialog().getByLabelText<HTMLSelectElement>('Used or added').value).toBe('used');
    expect(dialog().getByLabelText<HTMLInputElement>('Amount').value).toBe('2');
    expect(dialog().getByText('That’s what was recorded: nothing to correct.')).toBeTruthy();
    fireEvent.change(dialog().getByLabelText('Amount'), { target: { value: '1' } });
    expect(dialog().getByText('Correction: +1 box, 10 → 11 box')).toBeTruthy();
    await act(async () => {
      fireEvent.click(dialog().getByRole('button', { name: 'Save correction' }));
      await Promise.resolve();
    });
    expect(dialog().getByText('Say why you’re correcting it.')).toBeTruthy();
    expect(state.correct).not.toHaveBeenCalled();
    expect(dialog().getByText('Visible to your team in History')).toBeTruthy();
    await expectNoAxeViolations(document.body);
    fireEvent.change(dialog().getByLabelText('Why (required)'), {
      target: { value: ' Recounted the shelf ' },
    });
    await act(async () => {
      fireEvent.click(dialog().getByRole('button', { name: 'Save correction' }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(state.correct).toHaveBeenCalledWith(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'm001',
      expect.any(String),
      -1,
      ' Recounted the shelf ',
    );
    expect(state.onCorrected).toHaveBeenCalledWith(
      expect.objectContaining({ quantity: 11 }),
      expect.objectContaining({ id: 'm001' }),
      'Recounted the shelf',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    // Seen once on screen, and heard through the one status line.
    expect(screen.getAllByText('Correction saved. Now 11 box.')).toHaveLength(2);
    expect(screen.getByRole('status').textContent).toBe('Correction saved. Now 11 box.');
  });

  it('the starting quantity, from "added the item", targets the initial movement', async () => {
    state.audit = [created()];
    state.correct.mockRejectedValue(new Error('ALREADY_CORRECTED [409]'));
    await renderCorrectable(true);
    fireEvent.click(correctButtons()[0] as HTMLElement);
    expect(dialog().getByText('The starting quantity should have been')).toBeTruthy();
    expect(dialog().queryByLabelText('Used or added')).toBeNull();
    expect(dialog().getByLabelText<HTMLInputElement>('Amount').value).toBe('12');
    fireEvent.change(dialog().getByLabelText('Amount'), { target: { value: '10' } });
    expect(dialog().getByText('Correction: −2 box, 10 → 8 box')).toBeTruthy();
    fireEvent.change(dialog().getByLabelText('Why (required)'), { target: { value: 'Miscount' } });
    await act(async () => {
      fireEvent.click(dialog().getByRole('button', { name: 'Save correction' }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(state.correct.mock.calls[0]?.slice(1, 2)).toEqual(['init_itemAAAAAAAAAAAAAAA1']);
    expect(state.correct.mock.calls[0]?.[3]).toBe(10);
    const alert = dialog().getByRole('alert');
    expect(alert.textContent).toBe(
      'This change has already been corrected. Reload the page to see the correction.',
    );
    expect(document.activeElement).toBe(alert);
    await expectNoAxeViolations(document.body);
  });
});

describe('organised History (D-100)', () => {
  const chip = (name: string) => within(history()).getByRole('button', { name });
  const click = async (element: HTMLElement) => {
    await act(async () => {
      fireEvent.click(element);
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  const correction = (n: number) =>
    movementItem(n, {
      source: { type: 'correction', refId: 'm099' },
      correctsMovementId: 'm099',
      mode: undefined,
      performedBy: 'sasanUid',
      performedByName: 'Sasan Baho',
      previousQuantity: 10,
      newQuantity: 11,
      delta: 1,
    });

  it('day headings in the company zone; Load more joins the day it continues', async () => {
    // 30 entries a minute apart, all on 22 Oct ("Today"), then one on 21 Oct.
    state.movements = [
      ...Array.from({ length: 30 }, (_, i) => movementItem(i + 1)),
      movementItem(24 * 60),
    ];
    const { container } = await renderHistory(false);
    const headings = () =>
      within(history())
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent);
    expect(headings()).toEqual(['Today']);
    await click(screen.getByRole('button', { name: 'Load more' }));
    expect(headings()).toEqual(['Today', 'Yesterday']);
    expect(entries()).toHaveLength(31);
    await expectNoAxeViolations(container);
  });

  it('employees get All, Stock changes, Restock and Corrections; managers also Edits and Photos', async () => {
    const employee = await renderHistory(false);
    const names = () =>
      within(within(history()).getByRole('group', { name: 'Show' }))
        .getAllByRole('button')
        .map((b) => b.textContent);
    expect(names()).toEqual(['All', 'Stock changes', 'Restock', 'Corrections']);
    expect(chip('All').getAttribute('aria-pressed')).toBe('true');
    employee.unmount();
    await renderHistory(true);
    expect(names()).toEqual(['All', 'Stock changes', 'Restock', 'Edits', 'Photos', 'Corrections']);
  });

  it('a chip starts a fresh list from its own query, and the count is announced', async () => {
    state.audit = [auditItem(1)];
    state.movements = [movementItem(2), correction(3)];
    await renderHistory(true);
    expect(entries()).toHaveLength(3);
    state.calls = [];
    await click(chip('Corrections'));
    expect(chip('Corrections').getAttribute('aria-pressed')).toBe('true');
    expect(chip('All').getAttribute('aria-pressed')).toBe('false');
    expect(state.calls).toEqual(['movements(skipInitial=false)']);
    expect(entries()).toEqual(['Sasan Baho corrected an earlier change to “Tiramisu”']);
    expect(screen.getByRole('status').textContent).toBe('Showing 1 entry.');
    state.calls = [];
    await click(chip('Edits'));
    expect(state.calls).toEqual(['audit']);
    expect(entries()).toEqual(['Sasan Baho updated the item “Tiramisu”: description']);
  });

  it('Only mine keeps the person’s own entries, from every source', async () => {
    state.audit = [auditItem(1)];
    state.movements = [movementItem(2), correction(3)];
    await renderHistory(false);
    await click(within(history()).getByRole('switch', { name: 'Only mine' }));
    // bobUid is the viewer here: his use stays; Sasan's correction goes.
    expect(entries()).toEqual(['Bob Employee used 2 box of “Tiramisu”']);
  });

  it('Dates: both days included, in the company zone; the range is a chip that removes it', async () => {
    state.movements = [movementItem(1), movementItem(3 * 24 * 60)];
    await renderHistory(false);
    await click(within(history()).getByRole('button', { name: 'Dates' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Dates' }));
    fireEvent.change(sheet.getByLabelText('From'), { target: { value: '2026-10-19' } });
    fireEvent.change(sheet.getByLabelText('To'), { target: { value: '2026-10-19' } });
    await click(sheet.getByRole('button', { name: 'Show these dates' }));
    // Only the entry three days back (19 Oct, Toronto) is left.
    expect(entries()).toHaveLength(1);
    expect(within(history()).getAllByRole('heading', { level: 3 })[0]?.textContent).toBe(
      'Mon 19 Oct',
    );
    await click(within(history()).getByRole('button', { name: 'Remove the date range' }));
    expect(entries()).toHaveLength(2);
  });

  it('Dates refuses an end before the start, under the field', async () => {
    await renderHistory(false);
    await click(within(history()).getByRole('button', { name: 'Dates' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Dates' }));
    fireEvent.change(sheet.getByLabelText('From'), { target: { value: '2026-10-20' } });
    fireEvent.change(sheet.getByLabelText('To'), { target: { value: '2026-10-19' } });
    await click(sheet.getByRole('button', { name: 'Show these dates' }));
    expect(sheet.getByText('The end date is before the start date.')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Dates' })).toBeTruthy();
  });

  it('nothing matching says so, with a way back to everything', async () => {
    state.movements = [movementItem(1)];
    await renderHistory(false);
    await click(chip('Corrections'));
    expect(screen.getByText(HISTORY_MESSAGES.emptyFiltered)).toBeTruthy();
    await click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(chip('All').getAttribute('aria-pressed')).toBe('true');
    expect(entries()).toHaveLength(1);
  });

  it('Clear filters also removes the date range', async () => {
    state.movements = [movementItem(1)];
    await renderHistory(false);
    await click(within(history()).getByRole('button', { name: 'Dates' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Dates' }));
    fireEvent.change(sheet.getByLabelText('From'), { target: { value: '2026-10-01' } });
    fireEvent.change(sheet.getByLabelText('To'), { target: { value: '2026-10-01' } });
    await click(sheet.getByRole('button', { name: 'Show these dates' }));
    expect(screen.getByText(HISTORY_MESSAGES.emptyFiltered)).toBeTruthy();
    await click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(within(history()).queryByRole('button', { name: 'Remove the date range' })).toBeNull();
    expect(entries()).toHaveLength(1);
  });

  it('a change made on this page shows only when it matches the filter', async () => {
    const fresh = movementItem(0, { previousQuantity: 10, newQuantity: 15, delta: 5 });
    await renderHistory(false, [fresh]);
    expect(entries()).toHaveLength(1);
    await click(chip('Corrections'));
    expect(entries()).toHaveLength(0);
  });

  it('the cap note says how to reach older entries', () => {
    expect(HISTORY_MESSAGES.capped).toBe(
      'Showing the latest 200 entries. Narrow the dates to see older ones.',
    );
  });
});

describe('restock steps (D-137)', () => {
  const chip = (name: string) => within(history()).getByRole('button', { name });
  const restockStep = (n: number, type: string, extra: Record<string, unknown> = {}): HistoryItem =>
    ({
      key: `restock:r1:${String(n).padStart(4, '0')}_${type}`,
      kind: 'restock',
      id: `r1/${String(n).padStart(4, '0')}_${type}`,
      at: T - n * 60_000 + 2,
      unit: 'box',
      precision: 0,
      step: {
        type,
        actorUid: 'bobUid',
        actorName: 'Bob Employee',
        at: ts(T - n * 60_000 + 2),
        opId: 'opAAAAAAAAAAAAAAAAA1',
        toStatus: 'ordered',
        ...extra,
      },
    }) as HistoryItem;

  beforeEach(() => {
    state.restock = [
      restockStep(1, 'arrival_changed', {
        expectedArrivalDate: '2026-11-09',
        expectedArrivalTime: '09:00',
      }),
      restockStep(2, 'ordered', { quantity: 8, expectedArrivalDate: '2026-11-05' }),
      restockStep(3, 'follow_up'),
      restockStep(4, 'reported', { quantity: 6 }),
    ];
  });

  it('every member sees them, in Restock words, with the date only and never a note', async () => {
    const employee = await renderHistory(false);
    const text = history().textContent;
    expect(text).toContain('Bob Employee changed the arrival date to Mon 9 Nov');
    expect(text).toContain('Bob Employee marked it as ordered (8 box), arriving Thu 5 Nov');
    expect(text).toContain('Bob Employee followed up');
    expect(text).toContain('Bob Employee reported low stock, asking for 6 box');
    expect(text).not.toContain('09:00');
    expect(text).not.toMatch(/request|confirm|check/i);
    employee.unmount();
    await renderHistory(true);
    expect(history().textContent).toContain('reported low stock, asking for 6 box');
  });

  it('the Restock chip shows only them; Stock changes never reads them', async () => {
    state.movements = [movementItem(1)];
    await renderHistory(false);
    await act(async () => {
      fireEvent.click(chip('Restock'));
      await Promise.resolve();
    });
    expect(state.calls.at(-1)).toBe('restock');
    expect(history().textContent).toContain('followed up');
    expect(history().textContent).not.toContain('Tiramisu');
    state.calls.length = 0;
    await act(async () => {
      fireEvent.click(chip('Stock changes'));
      await Promise.resolve();
    });
    expect(state.calls).not.toContain('restock');
  });

  it('a restock step has no Correct button and no change chip, where a stock change has both', async () => {
    state.movements = [movementItem(9)];
    render(
      <ItemHistory
        companyId="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        itemId="itemAAAAAAAAAAAAAAA1"
        uid="sasanUid"
        isManager
        timeZone="America/Toronto"
        added={[]}
        canCorrect
        item={{ name: 'Tiramisu', unit: 'box', precision: 0, quantity: 10 }}
        onCorrected={state.onCorrected}
        onEntitlementChange={vi.fn()}
      />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    // The stock change offers Correct, so a step would too if it were treated as one.
    expect(within(history()).getAllByRole('button', { name: /^Correct: / })).toHaveLength(1);
    for (const text of [/followed up/, /reported low stock/, /marked it as ordered/]) {
      const row = within(history()).getByText(text).closest('li') as HTMLElement;
      expect(within(row).queryByRole('button')).toBeNull();
      expect(row.querySelector('[aria-hidden="true"].tabular-nums')).toBeNull();
    }
  });
});

describe('an import’s lines in History (the owner’s staging test)', () => {
  it('a new item’s import movement is its starting stock; the sentence beside it leaves the quantity out', async () => {
    const created = T - 60_000;
    const start = movementItem(1, {
      source: { type: 'import', refId: 'jobAAAAAAAAAAAAAAAA1' },
      mode: 'set',
      previousQuantity: 0,
      newQuantity: 30,
      delta: 30,
      createdAt: ts(created),
    });
    const imported: HistoryItem = {
      key: 'audit:imp',
      kind: 'audit',
      id: 'imp',
      at: created + 1,
      entry: {
        action: 'item.imported',
        actorType: 'user',
        actorUid: 'sasanUid',
        actorName: 'Sasan Baho',
        targetType: 'item',
        targetId: 'itemAAAAAAAAAAAAAAA1',
        summary: 'Updated an item (import)',
        metadata: {
          name: 'Tiramisu',
          jobId: 'jobAAAAAAAAAAAAAAAA1',
          fields: 'supplierId',
          quantity: 'set',
        },
        requestId: '00000000-0000-4000-8000-000000000009',
        createdAt: ts(created + 1),
      } as unknown as AuditEntryDoc,
    };
    render(
      <ItemHistory
        companyId="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        itemId="itemAAAAAAAAAAAAAAA1"
        uid="bobUid"
        isManager
        timeZone="America/Toronto"
        added={[imported, start]}
        item={{ name: 'Tiramisu', unit: 'box', precision: 0, quantity: 30, createdAtMs: created }}
      />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      await screen.findByText('set the starting stock of “Tiramisu” to 30 box by import'),
    ).toBeTruthy();
    expect(screen.getByText('Started at 30 box')).toBeTruthy();
    expect(screen.getByText('updated the supplier of “Tiramisu” by import')).toBeTruthy();
  });
});
