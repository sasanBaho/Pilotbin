import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const api = vi.hoisted(() => ({ restockApi: { reportLowStock: vi.fn() } }));
vi.mock('../api/restock-client', () => api);

import { ReportSheet, type ReportTarget } from './report-sheet';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as Parameters<typeof ReportSheet>[0]['companyId'];
const INK: ReportTarget = {
  id: 'itemAAAAAAAAAAAAAAA1',
  name: 'Cyan ink',
  unit: 'box',
  precision: 0,
  suggested: 6,
};
const failure = (code: string, details?: unknown) =>
  Object.assign(new Error(`${code} [400]`), { code: 'functions/x', details });

function renderSheet(target: ReportTarget | null = INK) {
  const onDone = vi.fn();
  const view = render(
    <ReportSheet
      companyId={C}
      target={target}
      timeZone="UTC"
      onClose={vi.fn()}
      onDone={onDone}
      onEntitlementChange={vi.fn()}
    />,
  );
  return { ...view, onDone };
}
const submit = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Report' }));
    await Promise.resolve();
  });
};
const quantity = () => screen.getByLabelText<HTMLInputElement>('How many to order (optional)');
const note = () => screen.getByLabelText<HTMLTextAreaElement>('Note (optional)');

beforeEach(() => {
  api.restockApi.reportLowStock.mockReset();
});

describe('Report low stock (D-126)', () => {
  it('prefilled with reorder-up-to minus the quantity; a note with a counter and who can read it', async () => {
    const { container } = renderSheet();
    expect(screen.getByRole('dialog', { name: 'Report low stock: “Cyan ink”' })).toBeTruthy();
    expect(quantity().value).toBe('6');
    expect(note().getAttribute('maxlength')).toBe('200');
    fireEvent.change(note(), { target: { value: 'Last box.' } });
    expect(screen.getByText('9/200')).toBeTruthy();
    expect(note().getAttribute('aria-describedby')).toContain(
      screen.getByText('Everyone in the company can read this.').id,
    );
    await expectNoAxeViolations(container);
  });

  it('no reorder level: empty, and optional', async () => {
    api.restockApi.reportLowStock.mockResolvedValue({ purchaseRequestId: 'r1', created: true });
    const { onDone } = renderSheet({ ...INK, suggested: null });
    expect(quantity().value).toBe('');
    await submit();
    expect(api.restockApi.reportLowStock).toHaveBeenCalledWith(
      C,
      expect.any(String),
      INK.id,
      undefined,
      undefined,
    );
    expect(onDone).toHaveBeenCalledWith(
      { ...INK, suggested: null },
      {
        kind: 'reported',
        purchaseRequestId: 'r1',
      },
    );
  });

  it('a quantity that is 0, not a number, or has too many decimals is refused before sending', async () => {
    renderSheet();
    for (const [value, message] of [
      ['0', 'Enter a number above 0, in box.'],
      ['abc', 'Enter a number above 0, in box.'],
      ['1.5', 'Use a whole number.'],
    ] as const) {
      fireEvent.change(quantity(), { target: { value } });
      await submit();
      expect(screen.getByText(message)).toBeTruthy();
    }
    expect(api.restockApi.reportLowStock).not.toHaveBeenCalled();
  });

  it('a failure stays in the sheet; a retry sends the same submission (one report at most)', async () => {
    api.restockApi.reportLowStock
      .mockRejectedValueOnce(failure('INTERNAL'))
      .mockResolvedValueOnce({ purchaseRequestId: 'r1', created: true });
    const { onDone } = renderSheet();
    fireEvent.change(note(), { target: { value: '  Last box.  ' } });
    await submit();
    expect(screen.getByRole('alert').textContent).toMatch(/won’t be sent twice/);
    await submit();
    const [first, second] = api.restockApi.reportLowStock.mock.calls;
    expect(first?.[1]).toBe(second?.[1]);
    expect(second?.slice(2)).toEqual([INK.id, 6, 'Last box.']);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('someone reported it meanwhile: closes with the open report, so the place can point to it', async () => {
    api.restockApi.reportLowStock.mockRejectedValue(
      failure('REQUEST_ALREADY_OPEN', { purchaseRequestId: 'open1' }),
    );
    const { onDone } = renderSheet();
    await submit();
    expect(onDone).toHaveBeenCalledWith(INK, { kind: 'already', purchaseRequestId: 'open1' });
  });
});
