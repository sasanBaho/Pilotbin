import type { AdjustStockResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const state = vi.hoisted(() => ({ adjust: vi.fn() }));
vi.mock('../api/items-client', () => ({ adjustStock: state.adjust }));

import { StockActions, type StockItem } from './stock-actions';

/** The item page's stock buttons and dialogs (D-084), every state, with axe. */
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

const onResult = vi.fn();
const onRefresh = vi.fn();
const onEntitlementChange = vi.fn();

function renderActions(item: StockItem = ITEM) {
  return render(
    <StockActions
      companyId={C}
      item={item}
      onResult={onResult}
      onRefresh={onRefresh}
      onEntitlementChange={onEntitlementChange}
    />,
  );
}
const open = (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  return within(screen.getByRole('dialog'));
};
const field = () => screen.getByRole('textbox');
const type = (value: string) => {
  fireEvent.change(field(), { target: { value } });
};
const save = async (label = 'Save') => {
  await act(async () => {
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: label }));
    await Promise.resolve();
  });
};

beforeEach(() => {
  state.adjust.mockReset();
  onResult.mockReset();
  onRefresh.mockReset();
  onEntitlementChange.mockReset();
});

describe('the buttons', () => {
  it('three 48 px buttons in one row of three on phones', async () => {
    const { container } = renderActions();
    const buttons = within(screen.getByRole('region', { name: 'Change the stock' })).getAllByRole(
      'button',
    );
    expect(buttons.map((b) => b.textContent)).toEqual([
      'Used',
      'Add stock',
      'Set counted quantity',
    ]);
    for (const button of buttons) expect(button.className).toContain('min-h-12');
    expect(buttons[0]?.parentElement?.className).toContain('grid-cols-3');
    await expectNoAxeViolations(container);
  });
});

describe('a dialog', () => {
  it('"Used": the unit, a decimal keypad, steppers and the live line; a bottom sheet on phones', async () => {
    renderActions();
    const dialog = open('Used');
    expect(screen.getByRole('dialog').className).toContain('max-sm:mt-auto');
    expect(dialog.getByRole('heading', { name: 'Used' })).toBeTruthy();
    expect(dialog.getByText('Tiramisu · 12 box in stock')).toBeTruthy();
    const input = dialog.getByLabelText('How many box were used?');
    expect(input.getAttribute('inputmode')).toBe('decimal');
    expect((input as HTMLInputElement).value).toBe('1');
    expect(dialog.getByText('12 box → 11 box')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'One more' }));
    expect(dialog.getByText('12 box → 10 box')).toBeTruthy();
    expect(input.getAttribute('aria-describedby')).toContain('preview');
    fireEvent.click(dialog.getByRole('button', { name: 'One less' }));
    fireEvent.click(dialog.getByRole('button', { name: 'One less' }));
    expect((input as HTMLInputElement).value).toBe('1');
    await expectNoAxeViolations(document.body);
  });

  it('"Add stock" and "Set counted quantity" start where they should', () => {
    renderActions();
    let dialog = open('Add stock');
    expect(dialog.getByLabelText('How many box to add?')).toBeTruthy();
    expect(dialog.getByText('12 box → 13 box')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    dialog = open('Set counted quantity');
    expect(dialog.getByLabelText<HTMLInputElement>('How many box did you count?').value).toBe('12');
    expect(dialog.getByText('12 box → 12 box')).toBeTruthy();
  });

  it('a wrong amount is explained under the field, with focus; nothing is sent', async () => {
    renderActions();
    open('Used');
    type('1.5');
    await save();
    expect(screen.getByText('Use a whole number (this item has no decimals).')).toBeTruthy();
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(field());
    expect(state.adjust).not.toHaveBeenCalled();
    await expectNoAxeViolations(document.body);
  });
});

describe('saving', () => {
  it('"Used 2": sent as −2; the result goes to the page and the notice is announced', async () => {
    state.adjust.mockResolvedValue(result(12, 10));
    renderActions();
    open('Used');
    type('2');
    await save();
    expect(state.adjust).toHaveBeenCalledWith(C, ITEM.id, expect.any(String), {
      mode: 'delta',
      delta: -2,
    });
    expect(onResult).toHaveBeenCalledWith(result(12, 10), 'delta');
    expect(screen.queryByRole('dialog')).toBeNull();
    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.textContent).toBe('Used 2 box. Now 10 box.');
    await expectNoAxeViolations(document.body);
  });

  it('a count sends the quantity the dialog opened at', async () => {
    state.adjust.mockResolvedValue(result(12, 14));
    renderActions();
    open('Set counted quantity');
    type('14');
    await save();
    expect(state.adjust).toHaveBeenCalledWith(C, ITEM.id, expect.any(String), {
      mode: 'set',
      quantity: 14,
      expectedQuantity: 12,
    });
    expect(screen.getByRole('status').textContent).toBe('Counted 14 box (was 12 box). Now 14 box.');
    expect(onResult).toHaveBeenCalledWith(result(12, 14), 'set');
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
    open('Add stock');
    await save();
    expect(screen.getByRole('alert').textContent).toBe(
      "That didn't work. Check your connection and try again.",
    );
    const dialog = within(screen.getByRole('dialog'));
    await act(async () => {
      fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
      fireEvent.click(dialog.getByRole('button', { name: /Sav/ }));
      await Promise.resolve();
    });
    expect(state.adjust).toHaveBeenCalledTimes(2);
    expect(dialog.getByRole('button', { name: 'Saving…' }).hasAttribute('disabled')).toBe(true);
    const [first, second] = state.adjust.mock.calls;
    expect(first?.[2]).toBe(second?.[2]);
    await act(async () => {
      finish(result(12, 13));
      await Promise.resolve();
    });
    expect(screen.getByRole('status').textContent).toBe('Added 1 box. Now 13 box.');
  });

  it('a new dialog gets a new request ID', async () => {
    state.adjust.mockResolvedValue(result(12, 11));
    renderActions();
    open('Used');
    await save();
    open('Used');
    await save();
    const [first, second] = state.adjust.mock.calls;
    expect(first?.[2]).not.toBe(second?.[2]);
  });
});

describe('refusals', () => {
  it('negative stock and the rate limit in plain words, focused, the dialog kept', async () => {
    state.adjust
      .mockRejectedValueOnce(failure('NEGATIVE_STOCK_NOT_ALLOWED'))
      .mockRejectedValueOnce(failure('RATE_LIMITED', { retryAfterSeconds: 42 }));
    renderActions();
    open('Used');
    type('20');
    await save();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(
      "There isn't that much “Tiramisu” in stock: this would take it below 0. Check the amount, or set the counted quantity instead.",
    );
    expect(document.activeElement).toBe(alert);
    await expectNoAxeViolations(document.body);
    await save();
    expect(screen.getByRole('alert').textContent).toBe(
      'Too many attempts. Try again in 42 seconds.',
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(onResult).not.toHaveBeenCalled();
  });

  it('a read-only refusal re-reads the access mode', async () => {
    state.adjust.mockRejectedValue(failure('ENTITLEMENT_READ_ONLY'));
    renderActions();
    open('Used');
    await save();
    expect(onEntitlementChange).toHaveBeenCalled();
  });
});

describe('a count that conflicts (QUANTITY_CHANGED)', () => {
  it('"Save anyway" sends the count again without the expected quantity, same request ID', async () => {
    state.adjust
      .mockRejectedValueOnce(failure('QUANTITY_CHANGED'))
      .mockResolvedValueOnce(result(9, 14));
    renderActions();
    open('Set counted quantity');
    type('14');
    await save();
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole('alert').textContent).toBe(
      'The stock of “Tiramisu” changed while you were counting. Count again from the new quantity, or save 14 box anyway.',
    );
    expect(dialog.getByRole('button', { name: 'Count again' })).toBeTruthy();
    await expectNoAxeViolations(document.body);
    await save('Save anyway');
    const [first, second] = state.adjust.mock.calls;
    expect(second?.[3]).toEqual({ mode: 'set', quantity: 14 });
    expect(second?.[2]).toBe(first?.[2]);
    expect(screen.getByRole('status').textContent).toBe('Counted 14 box (was 9 box). Now 14 box.');
  });

  it('"Count again" reads the latest quantity and starts the count from it', async () => {
    state.adjust.mockRejectedValueOnce(failure('QUANTITY_CHANGED'));
    onRefresh.mockResolvedValue(9);
    renderActions();
    open('Set counted quantity');
    type('14');
    await save();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Count again' }));
      await Promise.resolve();
    });
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('Tiramisu · 9 box in stock')).toBeTruthy();
    expect((field() as HTMLInputElement).value).toBe('9');
    state.adjust.mockResolvedValueOnce(result(9, 8));
    type('8');
    await save();
    expect(state.adjust.mock.calls[1]?.[3]).toEqual({
      mode: 'set',
      quantity: 8,
      expectedQuantity: 9,
    });
  });

  it('"Count again" that cannot read says so', async () => {
    state.adjust.mockRejectedValueOnce(failure('QUANTITY_CHANGED'));
    onRefresh.mockRejectedValue(new Error('offline'));
    renderActions();
    open('Set counted quantity');
    await save();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Count again' }));
      await Promise.resolve();
    });
    expect(
      within(screen.getByRole('dialog'))
        .getAllByRole('alert')
        .map((a) => a.textContent),
    ).toContain("We couldn't load the latest quantity. Check your connection and try again.");
  });
});
