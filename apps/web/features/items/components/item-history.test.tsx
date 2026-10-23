import type { StockMovementDoc } from '@pilotbin/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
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
  fail: false,
  calls: [] as string[],
  correct: vi.fn(),
  onCorrected: vi.fn(),
}));
vi.mock('../api/items-client', () => ({ correctMovement: state.correct }));
vi.mock('../../../lib/firebase/client', () => ({ getDb: () => ({}) }));
vi.mock('../history/history-sources', () => {
  const fake = (name: 'audit' | 'movements', label: string) => (after: number | null) => {
    state.calls.push(label);
    if (state.fail) return Promise.reject(new Error('offline'));
    const start = after ?? 0;
    const list = state[name].slice(start, start + 25);
    return Promise.resolve({ entries: list, cursor: list.length === 25 ? start + 25 : null });
  };
  return {
    auditSource: () => fake('audit', 'audit'),
    movementSource: (_db: unknown, _c: string, _i: string, o: { skipInitial: boolean }) =>
      fake('movements', `movements(skipInitial=${String(o.skipInitial)})`),
  };
});

import { HISTORY_MESSAGES, ItemHistory } from './item-history';

async function renderHistory(isManager: boolean, added: HistoryItem[] = []) {
  const result = render(
    <ItemHistory
      companyId="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      itemId="itemAAAAAAAAAAAAAAA1"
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
const entries = () =>
  within(screen.getByRole('list', { name: 'History, newest first' }))
    .getAllByRole('listitem')
    .map((li) => li.querySelector('p')?.textContent);

beforeEach(() => {
  state.audit = [];
  state.movements = [];
  state.fail = false;
  state.calls = [];
});

describe('who sees what', () => {
  it('managers: audit entries and movements, the initial movement left out', async () => {
    state.audit = [auditItem(1)];
    state.movements = [movementItem(2)];
    const { container } = await renderHistory(true);
    expect(state.calls.sort()).toEqual(['audit', 'movements(skipInitial=true)']);
    expect(entries()).toEqual([
      'Sasan Baho updated the item “Tiramisu”: description',
      'Bob Employee used 2 box of “Tiramisu” (12 → 10)',
    ]);
    expect(screen.getAllByRole('listitem')[0]?.querySelector('strong')?.textContent).toBe(
      'Sasan Baho ',
    );
    expect(screen.getAllByRole('listitem')[0]?.querySelector('time')?.textContent).toBe(
      'Thu 22 Oct, 11:29',
    );
    await expectNoAxeViolations(container);
  });

  it('employees: movements only; the audit log is never asked', async () => {
    state.audit = [auditItem(1)];
    state.movements = [movementItem(2)];
    await renderHistory(false);
    expect(state.calls).toEqual(['movements(skipInitial=false)']);
    expect(entries()).toEqual(['Bob Employee used 2 box of “Tiramisu” (12 → 10)']);
  });
});

describe('states', () => {
  it('loading: placeholders hidden from screen readers, and a status line', () => {
    render(
      <ItemHistory
        companyId="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        itemId="itemAAAAAAAAAAAAAAA1"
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
      'Bob Employee added 5 box to “Tiramisu” (10 → 15)',
      'Bob Employee used 2 box of “Tiramisu” (12 → 10)',
    ]);
  });
});

describe('the note (D-086)', () => {
  it('appears under its entry as plain text: markup is shown, never interpreted', async () => {
    const markup = '<b>bold</b> <img src=x onerror="alert(1)"> & “quotes”';
    state.movements = [movementItem(1, { note: markup }), movementItem(2)];
    const { container } = await renderHistory(false);
    const [first, second] = screen.getAllByRole('listitem');
    const noteLine = first?.querySelectorAll('p')[1];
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
      'Correct: Bob Employee used 2 box of “Tiramisu” (12 → 10)',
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
      'Sasan Baho corrected Bob Employee’s change from Thu 22 Oct, 11:28: used 2 box → used 1 box (+1 box, 10 → 11)',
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
    expect(dialog().getByText('used 2 box of “Tiramisu” (12 → 10)')).toBeTruthy();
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
