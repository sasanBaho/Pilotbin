import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ItemDoc } from '@pilotbin/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const api = vi.hoisted(() => ({
  restockApi: {
    readReport: vi.fn(),
    sendFollowUp: vi.fn(),
    withdrawReport: vi.fn(),
    reportLowStock: vi.fn(),
  },
}));
vi.mock('../api/restock-client', () => api);

import { RestockCard } from './restock-card';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as Parameters<typeof RestockCard>[0]['companyId'];
const DAY = 86_400_000;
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

function renderCard(target: ItemDoc, { uid = 'bobUid', isManager = false, canWrite = true } = {}) {
  const onChanged = vi.fn();
  const view = render(
    <RestockCard
      companyId={C}
      itemId="itemAAAAAAAAAAAAAAA1"
      item={target}
      uid={uid}
      isManager={isManager}
      canWrite={canWrite}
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
    // The sheet, prefilled with reorder-up-to minus the quantity (8 − 2).
    expect(screen.getByLabelText<HTMLInputElement>('How many to order (optional)').value).toBe('6');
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

  it('ordered: the date, the supplier and quantities, read-only for now; overdue says was due', async () => {
    const order = {
      status: 'ordered',
      orderedBy: 'alice',
      orderedByName: 'Alice Manager',
      orderedAt: ts(Date.now() - DAY),
      expectedArrivalDate: '2026-11-05',
      supplierId: 'supplierAAAAAAAAAAA1',
      supplierName: 'Northwind',
      orderedQuantity: 10,
      receivedQuantity: 4,
      receiptCount: 1,
      lastReceivedAt: ts(Date.now()),
      lastReceivedBy: 'bob',
      lastReceivedByName: 'Bob',
    };
    api.restockApi.readReport.mockResolvedValue(
      request({ ...order, overdueFrom: ts(Date.now() + DAY) }),
    );
    const ordered = item({
      state: 'ordered',
      requestId: RID,
      orderedAt: ts(1),
      expectedArrivalDate: '2026-11-05',
      overdueFrom: ts(Date.now() + DAY),
    });
    const { unmount } = renderCard(ordered);
    await settle();
    expect(screen.getByText('Arrives Thu 5 Nov')).toBeTruthy();
    expect(screen.getByText('Ordered · Thu 5 Nov')).toBeTruthy();
    expect(screen.getByText('From Northwind')).toBeTruthy();
    expect(screen.getByText('Ordered: 10 box')).toBeTruthy();
    expect(screen.getByText('Received so far: 4 box')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    unmount();

    api.restockApi.readReport.mockResolvedValue(
      request({ ...order, overdueFrom: ts(Date.now() - 1) }),
    );
    renderCard(item({ ...ordered.procurement, overdueFrom: ts(Date.now() - 1) }));
    await settle();
    expect(screen.getByText('Was due Thu 5 Nov')).toBeTruthy();
    expect(screen.getByText('Overdue · was due Thu 5 Nov')).toBeTruthy();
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
