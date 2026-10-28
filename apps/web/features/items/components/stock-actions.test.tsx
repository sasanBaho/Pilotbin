import type { AdjustStockResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const state = vi.hoisted(() => ({ adjust: vi.fn() }));
vi.mock('../api/items-client', () => ({ adjustStock: state.adjust }));

import {
  CONFIRM_ROW_MESSAGES,
  StockActions,
  type StockItem,
  type StockRequest,
} from './stock-actions';

/** The item page's Update dialog (D-086, D-087), every state, with axe. */
const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ITEM: StockItem = {
  id: 'itemAAAAAAAAAAAAAAA1',
  name: 'Tiramisu',
  unit: 'box',
  precision: 0,
  quantity: 12,
};
const result = (previousQuantity: number, newQuantity: number): AdjustStockResult => ({
  movementId: `mv_${'A'.repeat(20)}`,
  applied: true,
  previousQuantity,
  newQuantity,
  delta: newQuantity - previousQuantity,
  quantity: newQuantity,
  lowStock: newQuantity <= 4,
});
const failure = (code: string, details?: object) =>
  Object.assign(new Error(`${code} [400]`), details === undefined ? {} : { details });

const onSaved = vi.fn();
const onRefresh = vi.fn();
const onEntitlementChange = vi.fn();

function renderActions(item: StockItem = ITEM) {
  return render(
    <StockActions
      companyId={C}
      item={item}
      onSaved={onSaved}
      onRefresh={onRefresh}
      onEntitlementChange={onEntitlementChange}
    />,
  );
}
const dialog = () => within(screen.getByRole('dialog'));
const open = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Update' }));
  return dialog();
};
const quantity = () => dialog().getByLabelText<HTMLInputElement>('Quantity');
const note = () => dialog().getByLabelText<HTMLInputElement>('Note (optional)');
const type = (input: HTMLInputElement, value: string) => {
  fireEvent.change(input, { target: { value } });
};
const press = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(dialog().getByRole('button', { name }));
    await Promise.resolve();
    await Promise.resolve();
  });
};

beforeEach(() => {
  state.adjust.mockReset();
  onSaved.mockReset();
  onRefresh.mockReset();
  onEntitlementChange.mockReset();
});

describe('the button and the dialog', () => {
  it('one 48 px "Update" button; a bottom sheet on phones with the quantity prefilled', async () => {
    const { container } = renderActions();
    const update = screen.getByRole('button', { name: 'Update' });
    expect(update.className).toContain('min-h-12');
    // "+ / − Update" (D-119, was "±"): the icon is decorative; the name is exactly "Update".
    expect(update.textContent).toBe('Update');
    const icon = update.querySelector('svg[data-icon="plus-slash-minus"]');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    // A plus, a slash and a minus.
    expect([...(icon?.querySelectorAll('path') ?? [])].map((p) => p.getAttribute('d'))).toEqual([
      'M2 8h8M6 4v8',
      'M14 13l4-10',
      'M22 8h8',
    ]);
    expect(screen.queryByRole('button', { name: 'Used' })).toBeNull();
    await expectNoAxeViolations(container);
    open();
    expect(screen.getByRole('dialog').className).toContain('max-sm:mt-auto');
    expect(dialog().getByRole('heading', { name: 'Update stock' })).toBeTruthy();
    expect(dialog().getByText('Tiramisu · 12 box in stock')).toBeTruthy();
    expect(quantity().value).toBe('12');
    expect(quantity().getAttribute('inputmode')).toBe('decimal');
    expect(dialog().getByText('Confirm quantity 12 box')).toBeTruthy();
    expect(dialog().getByRole('button', { name: 'Confirm' })).toBeTruthy();
    await expectNoAxeViolations(document.body);
  });

  it('the live line names the change: "Used" lower, "Added" higher, "Confirm" unchanged', () => {
    renderActions();
    open();
    fireEvent.click(dialog().getByRole('button', { name: 'One less' }));
    expect(dialog().getByText('Used 1 box: 12 → 11 box')).toBeTruthy();
    expect(dialog().getByRole('button', { name: 'Save' })).toBeTruthy();
    type(quantity(), '15');
    expect(dialog().getByText('Added 3 box: 12 → 15 box')).toBeTruthy();
    expect(quantity().getAttribute('aria-describedby')).toContain('line');
    type(quantity(), '12');
    expect(dialog().getByRole('button', { name: 'Confirm' })).toBeTruthy();
  });

  it('a wrong quantity is explained under the field, with focus; nothing is sent', async () => {
    renderActions();
    open();
    type(quantity(), '1.5');
    await press('Save');
    expect(dialog().getByText('Use a whole number (this item has no decimals).')).toBeTruthy();
    expect(quantity().getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(quantity());
    expect(state.adjust).not.toHaveBeenCalled();
    await expectNoAxeViolations(document.body);
  });
});

describe('the note (D-086)', () => {
  it('optional, at most 200 characters, with the hint and a visible counter tied to the field', async () => {
    renderActions();
    open();
    expect(note().maxLength).toBe(200);
    expect(dialog().getByText('0/200')).toBeTruthy();
    type(note(), 'Spilled two');
    expect(dialog().getByText('11/200')).toBeTruthy();
    // The hint and the counter both describe the field.
    const described = (note().getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((describedBy) => document.getElementById(describedBy)?.textContent);
    expect(described).toEqual(['Visible to your team in History', '11/200']);
    await expectNoAxeViolations(document.body);
  });

  it('is sent with the count, trimmed; a blank note is not sent', async () => {
    state.adjust.mockResolvedValue(result(12, 10));
    renderActions();
    open();
    type(quantity(), '10');
    type(note(), '  Spilled two ');
    await press('Save');
    expect(state.adjust).toHaveBeenCalledWith(C, ITEM.id, expect.any(String), {
      mode: 'set',
      quantity: 10,
      expectedQuantity: 12,
      note: 'Spilled two',
    });
    expect(onSaved).toHaveBeenCalledWith({
      result: result(12, 10),
      mode: 'set',
      note: 'Spilled two',
      answered: false,
    });
    open();
    type(note(), '   ');
    await press('Confirm');
    expect(state.adjust.mock.calls[1]?.[3]).not.toHaveProperty('note');
  });
});

describe('saving', () => {
  it('always a count; the result goes to the page and the notice is announced', async () => {
    state.adjust.mockResolvedValue(result(12, 13));
    renderActions();
    open();
    type(quantity(), '13');
    await press('Save');
    expect(state.adjust).toHaveBeenCalledWith(C, ITEM.id, expect.any(String), {
      mode: 'set',
      quantity: 13,
      expectedQuantity: 12,
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.textContent).toBe('Added 1 box. Now 13 box.');
    await expectNoAxeViolations(document.body);
  });

  it('"Confirm" records the unchanged quantity and says so', async () => {
    state.adjust.mockResolvedValue(result(12, 12));
    renderActions();
    open();
    await press('Confirm');
    expect(state.adjust.mock.calls[0]?.[3]).toEqual({
      mode: 'set',
      quantity: 12,
      expectedQuantity: 12,
    });
    expect(screen.getByRole('status').textContent).toBe('Confirmed 12 box.');
  });

  it('a double tap sends once; a retry after a failure keeps the same request ID', async () => {
    let finish: (value: AdjustStockResult) => void = () => undefined;
    state.adjust.mockRejectedValueOnce(new Error('network')).mockImplementationOnce(
      () =>
        new Promise<AdjustStockResult>((resolve) => {
          finish = resolve;
        }),
    );
    renderActions();
    open();
    type(quantity(), '11');
    await press('Save');
    expect(dialog().getByRole('alert').textContent).toBe(
      "That didn't work. Check your connection and try again.",
    );
    await act(async () => {
      fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
      fireEvent.click(dialog().getByRole('button', { name: /Sav/ }));
      await Promise.resolve();
    });
    expect(state.adjust).toHaveBeenCalledTimes(2);
    expect(state.adjust.mock.calls[0]?.[2]).toBe(state.adjust.mock.calls[1]?.[2]);
    await act(async () => {
      finish(result(12, 11));
      await Promise.resolve();
    });
    expect(screen.getByRole('status').textContent).toBe('Used 1 box. Now 11 box.');
  });

  it('negative stock and the rate limit in plain words, focused, the dialog kept', async () => {
    state.adjust
      .mockRejectedValueOnce(failure('NEGATIVE_STOCK_NOT_ALLOWED'))
      .mockRejectedValueOnce(failure('RATE_LIMITED', { retryAfterSeconds: 42 }));
    renderActions();
    open();
    type(quantity(), '0');
    await press('Save');
    const alert = dialog().getByRole('alert');
    expect(alert.textContent).toContain('this would take it below 0');
    expect(document.activeElement).toBe(alert);
    await expectNoAxeViolations(document.body);
    await press('Save');
    expect(dialog().getByRole('alert').textContent).toBe(
      'Too many attempts. Try again in 42 seconds.',
    );
    expect(onSaved).not.toHaveBeenCalled();
  });
});

describe('when someone else changed it meanwhile (QUANTITY_CHANGED)', () => {
  async function conflictAt(now: number, typed: string) {
    state.adjust.mockRejectedValueOnce(failure('QUANTITY_CHANGED'));
    onRefresh.mockResolvedValue(now);
    renderActions();
    open();
    type(quantity(), typed);
    type(note(), 'Shelf count');
    await press(/Save|Confirm/);
  }

  it('reads the quantity now and offers my change first, then my total', async () => {
    await conflictAt(10, '11'); // I used 1 from 12; someone took it to 10
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(dialog().getByRole('alert').textContent).toBe(
      'The stock of “Tiramisu” changed to 10 box while you were updating it.',
    );
    const lines = dialog()
      .getAllByText(/: 10 → /)
      .map((p) => p.textContent);
    expect(lines).toEqual(['Used 1 box: 10 → 9 box', 'Added 1 box: 10 → 11 box']);
    const buttons = dialog()
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(buttons.slice(0, 2)).toEqual(['Apply my change to the new quantity', 'Keep my total']);
    await expectNoAxeViolations(document.body);
  });

  it('"Apply my change" sends the same difference as a change, same request ID, note kept', async () => {
    await conflictAt(10, '11');
    state.adjust.mockResolvedValueOnce(result(10, 9));
    await press('Apply my change to the new quantity');
    const [first, second] = state.adjust.mock.calls;
    expect(second?.[3]).toEqual({ mode: 'delta', delta: -1, note: 'Shelf count' });
    expect(second?.[2]).toBe(first?.[2]);
    expect(onSaved).toHaveBeenCalledWith({
      result: result(10, 9),
      mode: 'delta',
      note: 'Shelf count',
      answered: false,
    });
    expect(screen.getByRole('status').textContent).toBe('Used 1 box. Now 9 box.');
  });

  it('"Keep my total" sends my quantity without the expected one', async () => {
    await conflictAt(10, '11');
    state.adjust.mockResolvedValueOnce(result(10, 11));
    await press('Keep my total');
    expect(state.adjust.mock.calls[1]?.[3]).toEqual({
      mode: 'set',
      quantity: 11,
      note: 'Shelf count',
    });
  });

  it('a confirmation that conflicts offers only "Keep my total"', async () => {
    await conflictAt(10, '12');
    expect(dialog().queryByRole('button', { name: /Apply my change/ })).toBeNull();
    expect(dialog().getByText('Added 2 box: 10 → 12 box')).toBeTruthy();
    expect(dialog().getByRole('button', { name: 'Keep my total' })).toBeTruthy();
  });

  it('when the quantity now can’t be read, it says so and still offers "Keep my total"', async () => {
    state.adjust.mockRejectedValueOnce(failure('QUANTITY_CHANGED'));
    onRefresh.mockRejectedValue(new Error('offline'));
    renderActions();
    open();
    type(quantity(), '11');
    await press('Save');
    expect(dialog().getByRole('alert').textContent).toBe(
      "We couldn't load the latest quantity. Check your connection and try again.",
    );
    expect(dialog().queryByRole('button', { name: /Apply my change/ })).toBeNull();
    expect(dialog().getByRole('button', { name: 'Keep my total' })).toBeTruthy();
  });
});

describe('a confirm request on the item (D-093, D-109, D-111)', () => {
  const NOW = Date.now();
  const ts = (ms: number) => ({
    toMillis: () => ms,
    seconds: Math.floor(ms / 1000),
    nanoseconds: 0,
  });
  const entry = {
    id: 'reqAAAAAAAAAAAAAAAA1',
    request: {
      message: 'Shelf count before Friday, please.',
      scope: { kind: 'items' },
      itemCount: 1,
      remaining: 1,
      status: 'open',
      dueAt: ts(NOW + 86_400_000),
      createdBy: 'alice',
      createdByName: 'Alice Manager',
      createdAt: ts(NOW),
      updatedAt: ts(NOW),
    },
  } as unknown as NonNullable<StockRequest['entry']>;
  const answered = vi.fn<(movementId: string) => Promise<boolean>>();
  const withRequest = (request: Partial<StockRequest> = {}) =>
    render(
      <StockActions
        companyId={C}
        item={ITEM}
        onSaved={onSaved}
        onRefresh={onRefresh}
        onEntitlementChange={onEntitlementChange}
        request={{ entry, pending: true, answered, timeZone: 'UTC', ...request }}
      />,
    );
  const confirm = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Confirm 12 box/ }));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  beforeEach(() => {
    answered.mockReset();
  });

  it('"Please confirm quantity": the message, who asked, when, and a 48 px Confirm', async () => {
    const { container } = withRequest();
    const row = screen.getByRole('group', { name: CONFIRM_ROW_MESSAGES.title });
    expect(row.textContent).toContain('Shelf count before Friday, please.');
    expect(row.textContent).toMatch(/From Alice Manager · Due /);
    const button = within(row).getByRole('button', { name: /^Confirm 12 box/ });
    expect(button.className).toContain('min-h-12');
    await expectNoAxeViolations(container);
  });

  it('Confirm sends the quantity as a count with expectedQuantity, and says "Confirmed"', async () => {
    state.adjust.mockResolvedValue(result(12, 12));
    answered.mockResolvedValue(true);
    withRequest();
    await confirm();
    expect(state.adjust.mock.calls[0]?.[3]).toEqual({
      mode: 'set',
      quantity: 12,
      expectedQuantity: 12,
    });
    expect(answered).toHaveBeenCalledWith(`mv_${'A'.repeat(20)}`);
    expect(screen.getByRole('status').textContent).toBe('Confirmed 12 box.');
    expect(onSaved).toHaveBeenCalledWith({ result: result(12, 12), mode: 'set', answered: true });
  });

  it('the Update dialog says saving answers it; a different count says "Counted"', async () => {
    state.adjust.mockResolvedValue(result(12, 9));
    answered.mockResolvedValue(true);
    withRequest();
    open();
    expect(dialog().getByText('Saving answers the request from Alice Manager')).toBeTruthy();
    type(quantity(), '9');
    await press(/^Save/);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole('status').textContent).toBe('Counted 9 box (was 12).');
  });

  it('a stale pointer: the save goes through as an ordinary change, and says so', async () => {
    state.adjust.mockResolvedValue(result(12, 11));
    answered.mockResolvedValue(false);
    withRequest({ entry: null });
    expect(screen.queryByRole('group', { name: CONFIRM_ROW_MESSAGES.title })).toBeNull();
    open();
    expect(dialog().queryByText(/Saving answers the request/)).toBeNull();
    type(quantity(), '11');
    await press(/^Save/);
    await act(async () => {
      await Promise.resolve();
    });
    // Answered, it would say "Counted 11 box (was 12)."; the movement says it wasn't.
    expect(answered).toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toBe('Used 1 box. Now 11 box.');
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ answered: false }));
  });

  it('nothing pending: no read of the movement at all', async () => {
    state.adjust.mockResolvedValue(result(12, 11));
    withRequest({ entry: null, pending: false });
    open();
    type(quantity(), '11');
    await press(/^Save/);
    expect(answered).not.toHaveBeenCalled();
  });

  it('the quantity changed meanwhile: Confirm says so and re-reads the item', async () => {
    state.adjust.mockRejectedValue(failure('QUANTITY_CHANGED'));
    onRefresh.mockResolvedValue(10);
    withRequest();
    await confirm();
    expect(screen.getByText(CONFIRM_ROW_MESSAGES.changed)).toBeTruthy();
    expect(onRefresh).toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('a double tap confirms once', async () => {
    let finish: (value: AdjustStockResult) => void = () => undefined;
    state.adjust.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    withRequest();
    const button = screen.getByRole('button', { name: /^Confirm 12 box/ });
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
      await Promise.resolve();
    });
    expect(state.adjust).toHaveBeenCalledTimes(1);
    finish(result(12, 12));
  });
});
