import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ItemDoc } from '@pilotbin/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const api = vi.hoisted(() => ({
  restockApi: {
    readReport: vi.fn(),
    sendFollowUp: vi.fn(),
    withdrawReport: vi.fn(),
    reportLowStock: vi.fn(),
    markOrdered: vi.fn(),
    rejectReport: vi.fn(),
    cancelOrder: vi.fn(),
    changeArrival: vi.fn(),
    receiveDelivery: vi.fn(),
    readItemSuppliers: vi.fn(),
    readOrderSize: vi.fn(),
  },
}));
vi.mock('../api/restock-client', () => api);
vi.mock('../../items/queries/reference-names', () => ({
  useReferenceNames: () => ({
    state: 'ready',
    names: {
      supplier: { supplierAAAAAAAAAAA1: { name: 'Northwind', status: 'active' } },
      category: {},
      location: {},
    },
  }),
}));

import { arrivalLabel } from '../restock-messages';
import { RestockCard } from './restock-card';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as Parameters<typeof RestockCard>[0]['companyId'];
const DAY = 86_400_000;
// The order's arrival date comes from the clock (as `soon` does below), so it is never in the past
// and the card's date checks can't expire. arrivalLabel's own test pins the "Thu 5 Nov" format.
const ARRIVAL = new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10);
const ARRIVES = arrivalLabel(ARRIVAL);
const ts = (ms: number) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000), nanoseconds: 0 });
const RID = 'reqAAAAAAAAAAAAAAAA1';
const item = (procurement: ItemDoc['procurement'], status: 'active' | 'archived' = 'active') =>
  ({
    name: 'Cyan ink',
    unit: 'box',
    precision: 0,
    quantity: 2,
    reorderTarget: 8,
    status,
    procurement,
  }) as unknown as ItemDoc;
const reported = item({ state: 'reported', requestId: RID, reportedAt: ts(Date.now()) });
const request = (patch: Record<string, unknown> = {}) => ({
  itemId: 'itemAAAAAAAAAAAAAAA1',
  itemName: 'Cyan ink',
  unit: 'box',
  precision: 0,
  status: 'pending',
  requestedBy: 'bobUid',
  requestedByName: 'Bob Employee',
  createdAt: ts(Date.now() - 2 * DAY),
  suggestedQuantity: 6,
  note: 'Last box on the shelf.',
  followUpCount: 0,
  arrivalChangeCount: 0,
  receivedQuantity: 0,
  receiptCount: 0,
  updatedAt: ts(Date.now()),
  version: 1,
  ...patch,
});
const FOLLOW_UP = { minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 5 };

interface CardOptions {
  uid?: string;
  isManager?: boolean;
  canWrite?: boolean;
  /** null: not known yet (D-138). */
  canReceive?: boolean | null;
}

function renderCard(
  target: ItemDoc,
  { uid = 'bobUid', isManager = false, canWrite = true, canReceive = true }: CardOptions = {},
) {
  const onChanged = vi.fn();
  const view = render(
    <RestockCard
      companyId={C}
      itemId="itemAAAAAAAAAAAAAAA1"
      item={target}
      uid={uid}
      isManager={isManager}
      canWrite={canWrite}
      canReceive={canReceive}
      readOnlyText="This company is deactivated, so restocking is turned off."
      timeZone="UTC"
      followUp={FOLLOW_UP}
      onChanged={onChanged}
      onEntitlementChange={vi.fn()}
    />,
  );
  return { ...view, onChanged };
}
const settle = () =>
  act(async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });

beforeEach(() => {
  for (const fn of Object.values(api.restockApi)) fn.mockReset();
});

describe('the restock card (D-126)', () => {
  it('nothing open: Report low stock on any active item, and no read at all', async () => {
    const { container } = renderCard(item({ state: 'none' }));
    await settle();
    expect(screen.getByRole('heading', { name: 'Restock' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Report low stock' }));
    // "How many to order" starts empty (D-136, D-137): nothing to prefill it from.
    expect(screen.getByLabelText<HTMLInputElement>('How many to order (optional)').value).toBe('');
    expect(api.restockApi.readReport).not.toHaveBeenCalled();
    await expectNoAxeViolations(container);
  });

  it('an archived item with nothing open: no card', () => {
    const { container } = renderCard(item({ state: 'none' }, 'archived'));
    expect(container.textContent).toBe('');
  });

  it('reported: who, when, how many, the note; one read; Follow up for anyone; Withdraw for the reporter', async () => {
    api.restockApi.readReport.mockResolvedValue(request());
    api.restockApi.sendFollowUp.mockResolvedValue({ followUpNumber: 1, applied: true });
    const { onChanged } = renderCard(reported, { uid: 'someoneElse' });
    await settle();
    expect(api.restockApi.readReport).toHaveBeenCalledTimes(1);
    expect(api.restockApi.readReport).toHaveBeenCalledWith(C, RID);
    expect(screen.getByText(/^Reported by Bob Employee, /)).toBeTruthy();
    expect(screen.getByText('Asked for 6 box')).toBeTruthy();
    expect(screen.getByText('Last box on the shelf.')).toBeTruthy();
    // Not the reporter and not a manager: no Withdraw.
    expect(screen.queryByRole('button', { name: 'Withdraw report' })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Follow up' }));
      await Promise.resolve();
    });
    expect(api.restockApi.sendFollowUp).toHaveBeenCalledWith(C, expect.any(String), RID);
    expect(screen.getByText('Follow-up sent to the managers.')).toBeTruthy();
    expect(onChanged).toHaveBeenCalled();
  });

  it('too soon: Follow up off, saying from when', async () => {
    const createdAt = Date.UTC(2030, 0, 2, 9, 0);
    api.restockApi.readReport.mockResolvedValue(request({ createdAt: ts(createdAt) }));
    renderCard(reported);
    await settle();
    const button = screen.getByRole('button', { name: 'Follow up' });
    expect(button.hasAttribute('disabled')).toBe(true);
    const hint = screen.getByText('You can follow up from Thu 3 Jan, 09:00.');
    expect(button.getAttribute('aria-describedby')).toContain(hint.id);
  });

  it('every follow-up used: says so, and no button', async () => {
    api.restockApi.readReport.mockResolvedValue(
      request({ followUpCount: 5, lastFollowUpAt: ts(Date.now() - 3 * DAY), lastFollowUpBy: 'x' }),
    );
    renderCard(reported);
    await settle();
    expect(screen.queryByRole('button', { name: 'Follow up' })).toBeNull();
    expect(screen.getByText(/has had all its follow-ups \(5\)/)).toBeTruthy();
  });

  it('the reporter, or a manager, withdraws it after confirming', async () => {
    api.restockApi.readReport.mockResolvedValue(request());
    api.restockApi.withdrawReport.mockResolvedValue({
      status: 'cancelled',
      closeReason: 'cancelled',
      applied: true,
    });
    renderCard(reported, { uid: 'managerUid', isManager: true });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw report' }));
    expect(screen.getByRole('dialog', { name: 'Withdraw this report?' })).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
    expect(api.restockApi.withdrawReport).toHaveBeenCalledWith(C, expect.any(String), RID);
    expect(screen.getByText('Report withdrawn.')).toBeTruthy();
  });

  const order = {
    status: 'ordered',
    orderedBy: 'alice',
    orderedByName: 'Alice Manager',
    orderedAt: ts(Date.now() - DAY),
    expectedArrivalDate: ARRIVAL,
    supplierId: 'supplierAAAAAAAAAAA1',
    supplierName: 'Northwind',
    orderedQuantity: 10,
    receivedQuantity: 4,
    receiptCount: 1,
    lastReceivedAt: ts(Date.now()),
    lastReceivedBy: 'bob',
    lastReceivedByName: 'Bob',
  };
  const ordered = item({
    state: 'ordered',
    requestId: RID,
    orderedAt: ts(1),
    expectedArrivalDate: ARRIVAL,
    overdueFrom: ts(Date.now() + DAY),
  });

  it('ordered: the date, the supplier and quantities; Receive delivery for anyone, the order actions for managers only', async () => {
    api.restockApi.readReport.mockResolvedValue(
      request({ ...order, overdueFrom: ts(Date.now() + DAY) }),
    );
    const { unmount, container } = renderCard(ordered);
    await settle();
    expect(screen.getByText(`Arrives ${ARRIVES}`)).toBeTruthy();
    expect(screen.getByText(`Ordered · ${ARRIVES}`)).toBeTruthy();
    expect(screen.getByText('From Northwind')).toBeTruthy();
    expect(screen.getByText('Ordered: 10 box')).toBeTruthy();
    expect(screen.getByText('Received so far: 4 box')).toBeTruthy();
    // An employee receives; changing the date and cancelling are managers' (D-125).
    expect(screen.getByRole('button', { name: 'Receive delivery' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Change arrival date' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel order' })).toBeNull();
    // Not in an order group: no read of one.
    expect(api.restockApi.readOrderSize).not.toHaveBeenCalled();
    await expectNoAxeViolations(container);
    unmount();

    api.restockApi.readReport.mockResolvedValue(
      request({ ...order, overdueFrom: ts(Date.now() - 1) }),
    );
    renderCard(item({ ...ordered.procurement, overdueFrom: ts(Date.now() - 1) }), {
      isManager: true,
    });
    await settle();
    expect(screen.getByText(`Was due ${ARRIVES}`)).toBeTruthy();
    expect(screen.getByText(`Overdue · was due ${ARRIVES}`)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Change arrival date' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel order' })).toBeTruthy();
  });

  it('"Receive deliveries" off (D-135): no Receive delivery for an employee, and a line says who does it', async () => {
    api.restockApi.readReport.mockResolvedValue(
      request({ ...order, overdueFrom: ts(Date.now() + DAY) }),
    );
    const { unmount } = renderCard(ordered, { canReceive: false });
    await settle();
    expect(screen.queryByRole('button', { name: 'Receive delivery' })).toBeNull();
    expect(screen.getByText('A manager records deliveries in this company.')).toBeTruthy();
    unmount();
    // Read-only wins: the button is shown off, with why, and no switch line (§6.1).
    renderCard(ordered, { canReceive: false, canWrite: false });
    await settle();
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Receive delivery' });
    expect(button.disabled).toBe(true);
    expect(screen.queryByText('A manager records deliveries in this company.')).toBeNull();
  });

  it('live: turned off while the sheet is open, Save closes it and says a manager just turned it off', async () => {
    api.restockApi.readReport.mockResolvedValue(
      request({ ...order, overdueFrom: ts(Date.now() + DAY) }),
    );
    api.restockApi.receiveDelivery.mockRejectedValue(new Error('PERMISSION_DENIED [403]'));
    const card = (canReceive: boolean) => (
      <RestockCard
        companyId={C}
        itemId="itemAAAAAAAAAAAAAAA1"
        item={ordered}
        uid="bobUid"
        isManager={false}
        canWrite
        canReceive={canReceive}
        readOnlyText=""
        timeZone="UTC"
        followUp={FOLLOW_UP}
        onChanged={vi.fn()}
        onEntitlementChange={vi.fn()}
      />
    );
    const view = render(card(true));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Receive delivery' }));
    view.rerender(card(false));
    // The open sheet stays until Save (§8.2), though the card's button has gone.
    const sheet = screen.getByRole('dialog', { name: 'Receive delivery: “Cyan ink”' });
    await act(async () => {
      fireEvent.click(within(sheet).getByRole('button', { name: 'Save delivery' }));
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
    expect(screen.queryByRole('dialog', { name: 'Receive delivery: “Cyan ink”' })).toBeNull();
    expect(screen.getByText('A manager has just turned this off for employees.')).toBeTruthy();
  });

  it("the arrival is a date only (D-137): an older order's stored time is never shown, and none is asked", async () => {
    api.restockApi.readReport.mockResolvedValue(
      request({ ...order, expectedArrivalTime: '14:30', overdueFrom: ts(Date.now() + DAY) }),
    );
    renderCard(ordered, { isManager: true });
    await settle();
    expect(screen.getByText(`Arrives ${ARRIVES}`)).toBeTruthy();
    expect(screen.queryByText(/14:30/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Change arrival date' }));
    const sheet = within(screen.getByRole('dialog'));
    expect(sheet.queryByLabelText(/Time/)).toBeNull();
    expect(sheet.queryByText(/14:30/)).toBeNull();
    // The same date again: nothing is sent, so an older order's time isn't counted as a change.
    await act(async () => {
      fireEvent.submit(
        sheet.getByLabelText('Expected arrival date').closest('form') as HTMLElement,
      );
      await Promise.resolve();
    });
    expect(api.restockApi.changeArrival).not.toHaveBeenCalled();
    expect(screen.getByText('That was already the arrival date.')).toBeTruthy();
  });

  it('receiving not known yet (D-138): no Receive delivery and no "a manager records" line', async () => {
    api.restockApi.readReport.mockResolvedValue(
      request({ ...order, overdueFrom: ts(Date.now() + DAY) }),
    );
    renderCard(ordered, { canReceive: null });
    await settle();
    expect(screen.queryByRole('button', { name: 'Receive delivery' })).toBeNull();
    expect(screen.queryByText('A manager records deliveries in this company.')).toBeNull();
  });

  it('an order group: "Ordered with 3 other items", from one read of the group', async () => {
    api.restockApi.readReport.mockResolvedValue(
      request({ ...order, orderId: 'orderAAAAAAAAAAAAAA1', overdueFrom: ts(Date.now() + DAY) }),
    );
    api.restockApi.readOrderSize.mockResolvedValue(4);
    renderCard(ordered);
    await settle();
    expect(api.restockApi.readOrderSize).toHaveBeenCalledWith(C, 'orderAAAAAAAAAAAAAA1');
    expect(screen.getByText(/Ordered with 3 other items$/)).toBeTruthy();
  });

  it('Receive delivery: prefilled with what is left, says it can’t be corrected, then saves', async () => {
    api.restockApi.readReport.mockResolvedValue(
      request({ ...order, overdueFrom: ts(Date.now() + DAY) }),
    );
    api.restockApi.receiveDelivery.mockResolvedValue({
      movementId: 'mv_AAAAAAAAAAAAAAAAAAAA',
      applied: true,
      quantity: 8,
      lowStock: false,
      receivedQuantity: 10,
      status: 'received',
    });
    const onReceived = vi.fn();
    render(
      <RestockCard
        companyId={C}
        itemId="itemAAAAAAAAAAAAAAA1"
        item={ordered}
        uid="bobUid"
        isManager={false}
        canWrite
        canReceive
        readOnlyText=""
        timeZone="UTC"
        followUp={FOLLOW_UP}
        onChanged={vi.fn()}
        onReceived={onReceived}
        onEntitlementChange={vi.fn()}
      />,
    );
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Receive delivery' }));
    const sheet = screen.getByRole('dialog', { name: 'Receive delivery: “Cyan ink”' });
    expect(screen.getByLabelText<HTMLInputElement>('Quantity received').value).toBe('6');
    // 4 + 6 reaches the 10 ordered: Yes by default.
    expect(
      screen.getByRole<HTMLInputElement>('radio', { name: 'Yes, everything has arrived' }).checked,
    ).toBe(true);
    const final = screen.getByText(
      'A delivery can’t be corrected afterwards, so make sure the quantity is right.',
    );
    expect(
      screen.getByRole('button', { name: 'Save delivery' }).getAttribute('aria-describedby'),
    ).toBe(final.id);
    await expectNoAxeViolations(sheet);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save delivery' }));
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
    expect(api.restockApi.receiveDelivery).toHaveBeenCalledWith(C, expect.any(String), RID, {
      quantity: 6,
      complete: true,
      note: undefined,
    });
    expect(screen.getByText('Received 6 box. The order is complete.')).toBeTruthy();
    expect(onReceived).toHaveBeenCalledWith(expect.objectContaining({ kind: 'delivery' }));
  });

  it('managers: Mark as ordered and Don’t order on a report, Mark as ordered on an item nobody reported', async () => {
    api.restockApi.readReport.mockResolvedValue(request());
    renderCard(reported, { uid: 'managerUid', isManager: true });
    await settle();
    expect(screen.getByRole('button', { name: 'Mark as ordered' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Don’t order' }));
    expect(screen.getByRole('dialog', { name: 'Don’t order “Cyan ink”?' })).toBeTruthy();
  });

  it('employees: no Mark as ordered or Don’t order, anywhere on the card', async () => {
    api.restockApi.readReport.mockResolvedValue(request());
    const { unmount } = renderCard(reported, { uid: 'bobUid' });
    await settle();
    expect(screen.queryByRole('button', { name: 'Mark as ordered' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Don’t order' })).toBeNull();
    unmount();
    renderCard(item({ state: 'none' }));
    await settle();
    expect(screen.queryByRole('button', { name: 'Mark as ordered' })).toBeNull();
  });

  it('a manager orders an item nobody reported: kind item, the item’s supplier prefilled', async () => {
    api.restockApi.markOrdered.mockResolvedValue({
      purchaseRequestIds: [RID],
      orderId: null,
      applied: true,
    });
    const none = { ...item({ state: 'none' }), supplierId: 'supplierAAAAAAAAAAA1' } as ItemDoc;
    renderCard(none, { isManager: true });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Mark as ordered' }));
    expect(screen.getByLabelText<HTMLSelectElement>('Supplier (optional)').value).toBe(
      'supplierAAAAAAAAAAA1',
    );
    expect(api.restockApi.readItemSuppliers).not.toHaveBeenCalled();
    // Starts empty too (D-137): an item nobody reported has no amount to start from.
    const amount = screen.getByLabelText<HTMLInputElement>('How many of “Cyan ink” (optional)');
    expect(amount.value).toBe('');
    fireEvent.change(amount, { target: { value: '6' } });
    // The date is required.
    await act(async () => {
      fireEvent.click(
        screen.getAllByRole('button', { name: 'Mark as ordered' }).at(-1) as HTMLElement,
      );
      await Promise.resolve();
    });
    expect(screen.getByText('Choose the arrival date.')).toBeTruthy();
    expect(api.restockApi.markOrdered).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Expected arrival date'), {
      target: { value: '2099-01-01' },
    });
    // A new date clears the old error at once.
    expect(screen.queryByText('Choose the arrival date.')).toBeNull();
    await act(async () => {
      fireEvent.click(
        screen.getAllByRole('button', { name: 'Mark as ordered' }).at(-1) as HTMLElement,
      );
      await Promise.resolve();
    });
    // Over a year ahead is refused here too, before any call.
    expect(screen.getByText('Choose a date within a year from today.')).toBeTruthy();
    const soon = new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10);
    fireEvent.change(screen.getByLabelText('Expected arrival date'), { target: { value: soon } });
    await act(async () => {
      fireEvent.click(
        screen.getAllByRole('button', { name: 'Mark as ordered' }).at(-1) as HTMLElement,
      );
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
    expect(api.restockApi.markOrdered).toHaveBeenCalledWith(
      C,
      expect.any(String),
      { kind: 'item', itemId: 'itemAAAAAAAAAAAAAAA1', orderedQuantity: 6 },
      { date: soon },
      'supplierAAAAAAAAAAA1',
    );
    expect(screen.getByText('Marked as ordered.')).toBeTruthy();
  });

  it('read-only (deactivated): the buttons are off, with why', async () => {
    renderCard(item({ state: 'none' }), { canWrite: false });
    await settle();
    const button = screen.getByRole('button', { name: 'Report low stock' });
    expect(button.hasAttribute('disabled')).toBe(true);
    const why = screen.getByText('This company is deactivated, so restocking is turned off.');
    expect(button.getAttribute('aria-describedby')).toBe(why.id);
  });

  it('the report can’t be read: says so, with Try again', async () => {
    api.restockApi.readReport
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(request());
    renderCard(reported);
    await settle();
    expect(screen.getByText("Couldn't load the report.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(screen.getByText('Asked for 6 box')).toBeTruthy();
  });
});
