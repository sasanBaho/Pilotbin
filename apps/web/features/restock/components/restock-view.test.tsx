import type { GetEntitlementResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const state = vi.hoisted(() => ({
  search: new URLSearchParams(),
  /** The live company switches (D-135); undefined is the defaults. */
  switches: undefined as Record<string, boolean> | undefined,
}));
const api = vi.hoisted(() => ({
  restockApi: {
    readTabPage: vi.fn(),
    countRestock: vi.fn(),
    markOrdered: vi.fn(),
    rejectReport: vi.fn(),
    cancelOrder: vi.fn(),
    changeArrival: vi.fn(),
    receiveDelivery: vi.fn(),
    readItemSuppliers: vi.fn(),
    readReport: vi.fn(),
  },
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => state.search }));
vi.mock('../api/restock-client', () => api);
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Harbour Signs', timeZone: 'UTC', switches: state.switches }),
}));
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

import { RestockView } from './restock-view';

const DAY = 86_400_000;
const ts = (ms: number) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000), nanoseconds: 0 });
const report = (id: string, name: string, patch: Record<string, unknown> = {}) => ({
  id,
  request: {
    itemId: `item${id}`,
    itemName: name,
    unit: 'box',
    precision: 0,
    status: 'pending',
    requestedBy: 'bobUid',
    requestedByName: 'Bob Employee',
    createdAt: ts(Date.now() - DAY),
    suggestedQuantity: 6,
    followUpCount: 0,
    arrivalChangeCount: 0,
    receivedQuantity: 0,
    receiptCount: 0,
    updatedAt: ts(Date.now()),
    version: 1,
    ...patch,
  },
});
const ordered = (id: string, name: string, overdueMs: number, patch: object = {}) =>
  report(id, name, {
    status: 'ordered',
    orderedBy: 'alice',
    orderedByName: 'Alice Manager',
    orderedAt: ts(Date.now() - DAY),
    expectedArrivalDate: '2026-11-05',
    overdueFrom: ts(overdueMs),
    orderedQuantity: 10,
    ...patch,
  });

const entitlement = (accessMode: 'full' | 'read_only'): EntitlementState => ({
  state: 'ready',
  value: {
    accessMode,
    readOnlyReason: accessMode === 'read_only' ? ('deactivated' as const) : null,
    subscriptionStatus: 'trialing',
    trialEndsAt: Date.now(),
    showTrialBanner: false,
  } satisfies GetEntitlementResult,
});
const renderView = (role: 'manager' | 'employee', access: 'full' | 'read_only' = 'full') =>
  render(
    <CompanyContext value={{ companyId: C, role }}>
      <EntitlementContext value={{ entitlement: entitlement(access), refresh: vi.fn() }}>
        <RestockView />
      </EntitlementContext>
    </CompanyContext>,
  );
const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
const tab = (name: RegExp) =>
  within(screen.getByRole('navigation', { name: 'Restock lists' })).getByRole('link', { name });

beforeEach(() => {
  state.switches = {
    addItems: true,
    editItems: false,
    setStockLevels: true,
    addCustomFields: true,
    receiveDeliveries: true,
  };
  state.search = new URLSearchParams({ company: C });
  for (const fn of Object.values(api.restockApi)) fn.mockReset();
  api.restockApi.countRestock.mockImplementation((_c: string, kind: string) =>
    Promise.resolve({ pending: 2, ordered: 3, overdue: 1 }[kind]),
  );
  api.restockApi.readTabPage.mockResolvedValue({
    entries: [report('rA', 'Cyan ink', { note: 'Last box.' }), report('rB', 'Black toner')],
    cursor: null,
  });
});

describe('Items → Restock (D-128)', () => {
  it('three tabs as links, with the counts on two; Reported first, newest first, 25 a page', async () => {
    const { container } = renderView('employee');
    await settle();
    expect(screen.getByRole('heading', { name: 'Restock' })).toBeTruthy();
    expect(tab(/^Reported/).getAttribute('aria-current')).toBe('page');
    expect(tab(/^Reported/).textContent).toBe('Reported2');
    expect(tab(/^On order/).textContent).toBe('On order3 · 1 overdue');
    expect(tab(/^Closed/).textContent).toBe('Closed');
    expect(tab(/^On order/).getAttribute('href')).toMatch(
      new RegExp(`^/c/items/restock/?\\?tab=on-order&company=${C}$`),
    );
    expect(api.restockApi.readTabPage).toHaveBeenCalledWith(C, 'reported', null);
    expect(api.restockApi.countRestock).toHaveBeenCalledTimes(3);
    const list = screen.getByRole('list', { name: 'Reported' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getByText('Last box.')).toBeTruthy();
    expect(within(list).getByRole('link', { name: 'Cyan ink' }).getAttribute('href')).toMatch(
      new RegExp(`^/c/items/item/?\\?item=itemrA&company=${C}#restock$`),
    );
    await expectNoAxeViolations(container);
  });

  it('employees can’t order: no select mode, no Mark as ordered, and it says who does', async () => {
    renderView('employee');
    await settle();
    expect(screen.getByText('Managers mark reports as ordered.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Select to order' })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark as ordered' })).toBeNull();
  });

  it('managers select reports and mark them ordered together: all lines, one call', async () => {
    api.restockApi.readItemSuppliers.mockResolvedValue([
      'supplierAAAAAAAAAAA1',
      'supplierAAAAAAAAAAA1',
    ]);
    api.restockApi.markOrdered.mockResolvedValue({
      purchaseRequestIds: ['rA', 'rB'],
      orderId: 'orderAAAAAAAAAAAAAA1',
      applied: true,
    });
    renderView('manager');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Select to order' }));
    const bar = screen.getByRole('region', { name: 'Selected reports' });
    const mark = within(bar).getByRole<HTMLButtonElement>('button', { name: 'Mark as ordered' });
    expect(mark.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Cyan ink' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Black toner' }));
    expect(within(bar).getByText('2 selected')).toBeTruthy();
    // Don't order is one report at a time.
    expect(
      within(bar).getByRole<HTMLButtonElement>('button', { name: 'Don’t order' }).disabled,
    ).toBe(true);
    fireEvent.click(mark);
    const sheet = screen.getByRole('dialog', { name: 'Mark 2 items as ordered' });
    await settle();
    // Both items have the same supplier: prefilled (one read per item, when the sheet opens).
    expect(within(sheet).getByLabelText<HTMLSelectElement>('Supplier (optional)').value).toBe(
      'supplierAAAAAAAAAAA1',
    );
    const soon = new Date(Date.now() + 2 * DAY).toISOString().slice(0, 10);
    fireEvent.change(within(sheet).getByLabelText('Expected arrival date'), {
      target: { value: soon },
    });
    fireEvent.change(within(sheet).getByLabelText('How many of “Black toner” (optional)'), {
      target: { value: '' },
    });
    await act(async () => {
      fireEvent.click(within(sheet).getByRole('button', { name: 'Mark as ordered' }));
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
    expect(api.restockApi.markOrdered).toHaveBeenCalledWith(
      C,
      expect.any(String),
      {
        kind: 'requests',
        lines: [{ purchaseRequestId: 'rA', orderedQuantity: 6 }, { purchaseRequestId: 'rB' }],
      },
      { date: soon },
      'supplierAAAAAAAAAAA1',
    );
    expect(screen.getByText('Marked 2 items as ordered.')).toBeTruthy();
    // The list and the counts are read again.
    expect(api.restockApi.readTabPage).toHaveBeenCalledTimes(2);
    expect(api.restockApi.countRestock).toHaveBeenCalledTimes(6);
  });

  it('a selected report ordered or closed meanwhile: nothing saved, says so, reloads', async () => {
    api.restockApi.readItemSuppliers.mockResolvedValue([null]);
    api.restockApi.markOrdered.mockRejectedValue(
      Object.assign(new Error('REQUEST_NOT_PENDING [400]'), { code: 'functions/x' }),
    );
    renderView('manager');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Select to order' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Cyan ink' }));
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Selected reports' })).getByRole('button', {
        name: 'Mark as ordered',
      }),
    );
    const sheet = screen.getByRole('dialog', { name: 'Mark as ordered: “Cyan ink”' });
    fireEvent.change(within(sheet).getByLabelText('Expected arrival date'), {
      target: { value: new Date(Date.now() + DAY).toISOString().slice(0, 10) },
    });
    await act(async () => {
      fireEvent.click(within(sheet).getByRole('button', { name: 'Mark as ordered' }));
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
    expect(screen.getByText(/^Some of these were ordered or closed meanwhile/)).toBeTruthy();
    expect(api.restockApi.readTabPage).toHaveBeenCalledTimes(2);
  });

  it('On order: Overdue on top as the query orders it; Receive for everyone; the ⋯ for managers only', async () => {
    state.search = new URLSearchParams({ company: C, tab: 'on-order' });
    api.restockApi.readTabPage.mockResolvedValue({
      entries: [
        ordered('o1', 'Glue sticks', Date.now() - 1, {
          receivedQuantity: 4,
          receiptCount: 1,
          lastReceivedAt: ts(1),
          lastReceivedBy: 'b',
          lastReceivedByName: 'B',
        }),
        ordered('o2', 'Tape', Date.now() + DAY, {
          supplierName: 'Northwind',
          supplierId: 'supplierAAAAAAAAAAA1',
        }),
      ],
      cursor: null,
    });
    const { unmount } = renderView('employee');
    await settle();
    expect(api.restockApi.readTabPage).toHaveBeenCalledWith(C, 'on-order', null);
    const rows = within(screen.getByRole('list', { name: 'On order' })).getAllByRole('listitem');
    expect(within(rows[0] as HTMLElement).getByText('Overdue · was due Thu 5 Nov')).toBeTruthy();
    expect(within(rows[0] as HTMLElement).getByText('4 of 10 box received')).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText('Ordered · Thu 5 Nov')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Receive delivery: / })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^More actions for / })).toBeNull();
    unmount();

    renderView('manager');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Tape' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cancel order' }));
    expect(screen.getByRole('dialog', { name: 'Cancel the order for “Tape”?' })).toBeTruthy();
  });

  it('"Receive deliveries" off (D-135): no Receive delivery for an employee, one line says who does; managers keep it', async () => {
    state.search = new URLSearchParams({ company: C, tab: 'on-order' });
    state.switches = {
      addItems: true,
      editItems: false,
      setStockLevels: true,
      addCustomFields: true,
      receiveDeliveries: false,
    };
    api.restockApi.readTabPage.mockResolvedValue({
      entries: [ordered('o1', 'Glue sticks', Date.now() + DAY)],
      cursor: null,
    });
    try {
      const { unmount } = renderView('employee');
      await settle();
      expect(screen.queryByRole('button', { name: /^Receive delivery: / })).toBeNull();
      expect(screen.getByText('A manager records deliveries in this company.')).toBeTruthy();
      unmount();
      renderView('manager');
      await settle();
      expect(screen.getByRole('button', { name: 'Receive delivery: Glue sticks' })).toBeTruthy();
      expect(screen.queryByText('A manager records deliveries in this company.')).toBeNull();
    } finally {
      state.switches = {
        addItems: true,
        editItems: false,
        setStockLevels: true,
        addCustomFields: true,
        receiveDeliveries: true,
      };
    }
  });

  it('read-only (deactivated): every action off, with the reason', async () => {
    renderView('manager', 'read_only');
    await settle();
    expect(
      screen.getByText('This company is deactivated, so restocking is turned off.'),
    ).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Select to order' }).disabled,
    ).toBe(true);
  });

  it('Closed: how and when each closed, and by whom; notes aren’t shown', async () => {
    state.search = new URLSearchParams({ company: C, tab: 'closed' });
    const closed = (reason: string, status: string) => ({
      status,
      closedAt: ts(Date.UTC(2026, 9, 29, 10)),
      closedBy: 'a',
      closedByName: 'Alice Manager',
      closeReason: reason,
    });
    api.restockApi.readTabPage.mockResolvedValue({
      entries: [
        report('c1', 'Ink', { ...closed('rejected', 'rejected'), decisionNote: 'SECRET' }),
        report('c2', 'Tape', closed('withdrawn', 'cancelled')),
      ],
      cursor: null,
    });
    renderView('employee');
    await settle();
    expect(screen.getByText('Not ordered, Thu 29 Oct, 10:00 by Alice Manager')).toBeTruthy();
    expect(screen.getByText('Withdrawn, Thu 29 Oct, 10:00 by Alice Manager')).toBeTruthy();
    expect(screen.queryByText(/SECRET/)).toBeNull();
  });

  it('an empty tab says so; a failed one offers Try again', async () => {
    api.restockApi.readTabPage.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({
      entries: [],
      cursor: null,
    });
    renderView('employee');
    await settle();
    expect(
      screen.getByText("We couldn't load this list. Make sure you're online and try again."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(screen.getByText('No low-stock reports right now.')).toBeTruthy();
  });
});

describe('while the switches load (D-138)', () => {
  it('On order: no Receive delivery and no "a manager records" line for an employee yet; a manager has it', async () => {
    state.search = new URLSearchParams({ company: C, tab: 'on-order' });
    state.switches = undefined;
    api.restockApi.readTabPage.mockResolvedValue({
      entries: [ordered('o1', 'Glue sticks', Date.now() + DAY)],
      cursor: null,
    });
    try {
      const employee = renderView('employee');
      await settle();
      expect(screen.queryByRole('button', { name: /^Receive delivery: / })).toBeNull();
      expect(screen.queryByText('A manager records deliveries in this company.')).toBeNull();
      employee.unmount();
      renderView('manager');
      await settle();
      expect(screen.getByRole('button', { name: 'Receive delivery: Glue sticks' })).toBeTruthy();
    } finally {
      state.switches = {
        addItems: true,
        editItems: false,
        setStockLevels: true,
        addCustomFields: true,
        receiveDeliveries: true,
      };
    }
  });
});
