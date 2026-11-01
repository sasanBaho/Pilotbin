import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  restockApi: { receiveDelivery: vi.fn() },
  adjustStock: vi.fn(),
}));
vi.mock('../api/restock-client', () => ({ restockApi: api.restockApi }));
vi.mock('../../items/api/items-client', () => ({ adjustStock: api.adjustStock }));

import { ReceiveSheet, type ReceiveTarget } from './receive-sheet';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as Parameters<typeof ReceiveSheet>[0]['companyId'];
const target = (order: Partial<ReceiveTarget['order']> = {}): ReceiveTarget => ({
  purchaseRequestId: 'reqAAAAAAAAAAAAAAAA1',
  itemId: 'itemAAAAAAAAAAAAAAA1',
  name: 'Glue sticks',
  order: {
    orderedQuantity: 10,
    receivedQuantity: 0,
    receiptCount: 0,
    precision: 0,
    unit: 'box',
    ...order,
  },
});
const onDone = vi.fn();
const renderSheet = (t: ReceiveTarget) =>
  render(
    <ReceiveSheet
      companyId={C}
      target={t}
      timeZone="UTC"
      onClose={vi.fn()}
      onDone={onDone}
      onEntitlementChange={vi.fn()}
    />,
  );
const sheet = () => within(screen.getByRole('dialog'));
const save = async (name = 'Save delivery') => {
  await act(async () => {
    fireEvent.click(sheet().getByRole('button', { name }));
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });
};

beforeEach(() => {
  api.restockApi.receiveDelivery.mockReset();
  api.adjustStock.mockReset();
  onDone.mockReset();
});

describe('Receive delivery (D-125 §10, D-128)', () => {
  it('nothing has arrived yet: 0 is refused before any call', async () => {
    renderSheet(target());
    fireEvent.change(sheet().getByLabelText('Quantity received'), { target: { value: '0' } });
    fireEvent.click(sheet().getByRole('radio', { name: 'Yes, everything has arrived' }));
    await save();
    expect(sheet().getByText('Enter what arrived, above 0.')).toBeTruthy();
    expect(api.restockApi.receiveDelivery).not.toHaveBeenCalled();
  });

  it('after a delivery, 0 with Yes closes the order without stock', async () => {
    api.restockApi.receiveDelivery.mockResolvedValue({
      movementId: null,
      applied: true,
      quantity: 4,
      lowStock: true,
      receivedQuantity: 4,
      status: 'received',
    });
    renderSheet(target({ receivedQuantity: 4, receiptCount: 1 }));
    expect(
      sheet().getByText('Nothing more is coming? Enter 0 and choose Yes to close the order.'),
    ).toBeTruthy();
    fireEvent.change(sheet().getByLabelText('Quantity received'), { target: { value: '0' } });
    fireEvent.click(sheet().getByRole('radio', { name: 'Yes, everything has arrived' }));
    await save();
    expect(api.restockApi.receiveDelivery).toHaveBeenCalledWith(
      C,
      expect.any(String),
      'reqAAAAAAAAAAAAAAAA1',
      { quantity: 0, complete: true, note: undefined },
    );
    expect(onDone).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ text: 'The order is closed.' }),
    );
  });

  it('the 20th delivery: only Yes, with why, and it is sent as complete', async () => {
    api.restockApi.receiveDelivery.mockResolvedValue({
      movementId: 'mv_AAAAAAAAAAAAAAAAAAAA',
      applied: true,
      quantity: 9,
      lowStock: false,
      receivedQuantity: 9,
      status: 'received',
    });
    renderSheet(target({ receivedQuantity: 8, receiptCount: 19, orderedQuantity: 20 }));
    expect(
      sheet().getByText('This is the 20th delivery for this order, so it closes the order.'),
    ).toBeTruthy();
    expect(sheet().queryByRole('radio')).toBeNull();
    fireEvent.change(sheet().getByLabelText('Quantity received'), { target: { value: '1' } });
    await save();
    expect(api.restockApi.receiveDelivery).toHaveBeenCalledWith(
      C,
      expect.any(String),
      'reqAAAAAAAAAAAAAAAA1',
      expect.objectContaining({ quantity: 1, complete: true }),
    );
  });

  it('someone completed it meanwhile: says so, and adds the quantity to stock instead (same submission)', async () => {
    api.restockApi.receiveDelivery.mockRejectedValue(
      Object.assign(new Error('REQUEST_NOT_ORDERED [400]'), { code: 'functions/x' }),
    );
    api.adjustStock.mockResolvedValue({
      movementId: 'mv_AAAAAAAAAAAAAAAAAAAA',
      applied: true,
      previousQuantity: 2,
      newQuantity: 12,
      delta: 10,
      quantity: 12,
      lowStock: false,
    });
    renderSheet(target());
    await save();
    expect(
      sheet().getByText(
        'This order was completed or cancelled meanwhile, so the delivery wasn’t recorded.',
      ),
    ).toBeTruthy();
    const sent = api.restockApi.receiveDelivery.mock.calls[0]?.[1] as string;
    await save('Add it to stock instead');
    expect(api.adjustStock).toHaveBeenCalledWith(C, 'itemAAAAAAAAAAAAAAA1', sent, {
      mode: 'delta',
      delta: 10,
    });
    expect(onDone).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: 'stock', text: 'Added 10 box to stock.' }),
    );
  });
});

describe('a manager turned "Receive deliveries" off meanwhile (D-135 §5.3)', () => {
  const fill = () => {
    fireEvent.change(sheet().getByLabelText('Quantity received'), { target: { value: '3' } });
    fireEvent.click(sheet().getByRole('radio', { name: /^No/ }));
  };
  const renderWith = (canReceive: boolean, onTurnedOff: () => void) =>
    render(
      <ReceiveSheet
        companyId={C}
        target={target()}
        timeZone="UTC"
        canReceive={canReceive}
        onClose={vi.fn()}
        onTurnedOff={onTurnedOff}
        onDone={onDone}
        onEntitlementChange={vi.fn()}
      />,
    );

  it('refused, and the switch is now off: the sheet hands over to onTurnedOff, nothing else said', async () => {
    api.restockApi.receiveDelivery.mockRejectedValue(new Error('PERMISSION_DENIED [403]'));
    const onTurnedOff = vi.fn();
    renderWith(false, onTurnedOff);
    fill();
    await save();
    expect(onTurnedOff).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('refused with the switch still on: the usual message, and no hand-over', async () => {
    api.restockApi.receiveDelivery.mockRejectedValue(new Error('PERMISSION_DENIED [403]'));
    const onTurnedOff = vi.fn();
    renderWith(true, onTurnedOff);
    fill();
    await save();
    expect(onTurnedOff).not.toHaveBeenCalled();
    expect(sheet().getByRole('alert')).toBeTruthy();
  });
});
