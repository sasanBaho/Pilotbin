import type { GetEntitlementResult, ItemDoc } from '@pilotbin/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ID = 'itemAAAAAAAAAAAAAAA1';
const ts = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };

type CostState = { state: 'loading' } | { state: 'ready'; minor: number | null };
const state = vi.hoisted(() => ({
  data: { state: 'loading' },
  replace: vi.fn(),
  update: vi.fn(),
  /** The live company switches (D-135); undefined is the defaults. */
  switches: undefined as Record<string, boolean> | undefined,
}));
/** The item's cost as the listener hands it (D-136), and whether the view turned it on. */
const cost = vi.hoisted((): { value: CostState; enabled: boolean[] } => ({
  value: { state: 'ready', minor: null },
  enabled: [],
}));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({
    name: null,
    timeZone: null,
    switches: state.switches,
    currency: 'USD',
  }),
}));
vi.mock('../queries/use-item-cost', () => ({
  useItemCost: (_company: string, _item: string | null, enabled: boolean) => {
    cost.enabled.push(enabled);
    return enabled ? cost.value : { state: 'off' };
  },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: state.replace }),
  useSearchParams: () =>
    new URLSearchParams({ company: 'a'.repeat(32), item: 'itemAAAAAAAAAAAAAAA1' }),
}));
vi.mock('../queries/use-item-form-data', () => ({
  useItemFormData: () => ({ data: state.data, reload: vi.fn() }),
}));
vi.mock('../queries/reference-names', () => ({
  useReferenceNames: () => ({
    state: 'ready',
    names: { category: {}, supplier: {}, location: {} },
  }),
  rememberReferenceName: vi.fn(),
}));
vi.mock('../api/items-client', () => ({ updateItem: state.update }));
vi.mock('../../catalog/api/catalog-client', () => ({ createReferenceEntry: vi.fn() }));

import { EDIT_MESSAGES, ItemEditView } from './item-edit-view';

const item = (extra: Partial<ItemDoc> = {}) =>
  ({
    name: 'Black ink 700 ml',
    nameLower: 'black ink 700 ml',
    sku: 'INK-BK',
    skuLower: 'ink-bk',
    categoryId: null,
    supplierId: null,
    locationId: null,
    custom: {},
    unit: 'each',
    precision: 0,
    quantity: 3,
    minQuantity: 4,
    lowStock: true,
    status: 'active',
    procurement: { state: 'none' },
    createdAt: ts,
    createdBy: 'aliceUid01',
    createdByName: 'Alice',
    updatedAt: ts,
    updatedBy: 'aliceUid01',
    version: 5,
    ...extra,
  }) as ItemDoc;
const ready = (extra: Partial<ItemDoc> = {}) => ({
  state: 'ready',
  units: [
    { label: 'each', precision: 0 },
    { label: 'kg', precision: 3 },
  ],
  fields: [],
  item: item(extra),
});
const entitlement = (accessMode: 'full' | 'read_only'): EntitlementState => ({
  state: 'ready',
  value: {
    accessMode,
    readOnlyReason: accessMode === 'read_only' ? ('trial' as const) : null,
    subscriptionStatus: 'trialing',
    trialEndsAt: Date.now(),
    showTrialBanner: false,
  } satisfies GetEntitlementResult,
});
const treeFor = (role: 'manager' | 'employee' = 'manager', ent = entitlement('full')) => (
  <CompanyContext value={{ companyId: C, role }}>
    <EntitlementContext value={{ entitlement: ent, refresh: vi.fn() }}>
      <ItemEditView />
    </EntitlementContext>
  </CompanyContext>
);
const renderView = (role: 'manager' | 'employee' = 'manager', ent = entitlement('full')) =>
  render(
    <CompanyContext value={{ companyId: C, role }}>
      <EntitlementContext value={{ entitlement: ent, refresh: vi.fn() }}>
        <ItemEditView />
      </EntitlementContext>
    </CompanyContext>,
  );
const save = async () => {
  await act(async () => {
    fireEvent.submit(screen.getByRole('button', { name: 'Save changes' }));
    await Promise.resolve();
  });
};
const itemPage = `/c/items/item/?item=${ID}&company=${C}`;

beforeEach(() => {
  state.switches = {
    addItems: true,
    editItems: false,
    setStockLevels: true,
    addCustomFields: true,
    receiveDeliveries: true,
  };
  state.switches = {
    addItems: true,
    editItems: false,
    setStockLevels: true,
    addCustomFields: true,
    receiveDeliveries: true,
  };
  state.data = ready();
  cost.value = { state: 'ready', minor: null };
  cost.enabled = [];
  state.replace.mockReset();
  state.update.mockReset();
});

describe('who may edit', () => {
  it('employees, read-only companies, archived and missing items get a notice and no form', () => {
    const employee = renderView('employee');
    expect(screen.getByRole('status').textContent).toBe(EDIT_MESSAGES.managersOnly);
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    employee.unmount();
    const readOnly = renderView('manager', entitlement('read_only'));
    expect(screen.getByRole('alert').textContent).toBe(EDIT_MESSAGES.readOnly);
    readOnly.unmount();
    state.data = ready({ status: 'archived' });
    const archived = renderView();
    expect(screen.getByRole('status').textContent).toBe(EDIT_MESSAGES.archived);
    archived.unmount();
    state.data = { state: 'missing' };
    renderView();
    expect(screen.getByRole('status').textContent).toBe(EDIT_MESSAGES.missing);
  });
});

describe('an archived item (2026-11-16)', () => {
  it('a manager gets "Show archived items", to Items filtered to Archived', () => {
    state.data = ready({ status: 'archived' });
    renderView();
    const link = screen.getByRole('link', { name: EDIT_MESSAGES.showArchived });
    expect(link.getAttribute('href')?.replace('/?', '?')).toBe(
      `/c/items?show=archived&company=${C}`,
    );
  });
});

describe('"New supplier…" and "New location…" on Edit (D-152)', () => {
  const optionsOf = (label: string) =>
    [...screen.getByLabelText<HTMLSelectElement>(label).options].map((o) => o.textContent);

  it('a manager has both; an employee allowed to edit has neither', () => {
    const manager = renderView('manager');
    expect(optionsOf('Supplier')).toEqual(['No supplier', 'New supplier…']);
    expect(optionsOf('Location')).toEqual(['No location', 'New location…']);
    manager.unmount();
    state.switches = { ...state.switches, editItems: true };
    renderView('employee');
    expect(optionsOf('Supplier')).toEqual(['No supplier']);
    expect(optionsOf('Location')).toEqual(['No location']);
  });
});

describe('an employee with "Edit item details" on (D-135 §3)', () => {
  const on = (more: Record<string, boolean> = {}) => {
    state.switches = {
      addItems: true,
      editItems: true,
      setStockLevels: true,
      addCustomFields: true,
      receiveDeliveries: true,
      ...more,
    };
  };

  it('details only: the unit is shown, not offered, and there are no Decimals', async () => {
    on();
    const { container } = renderView('employee');
    expect(screen.getByLabelText('Name')).toBeTruthy();
    for (const label of ['SKU', 'Description', 'Order link']) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    expect(screen.queryByLabelText('Decimals')).toBeNull();
    expect(screen.queryByRole('combobox', { name: /^Unit/ })).toBeNull();
    expect(screen.getByText('Only managers change the unit.')).toBeTruthy();
    expect(screen.queryByLabelText('Starting quantity')).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('the levels follow "Set low-stock levels" as well', () => {
    on({ setStockLevels: false });
    const off = renderView('employee');
    expect(screen.queryByLabelText(/^Minimum/)).toBeNull();
    off.unmount();
    on();
    renderView('employee');
    expect(screen.getByLabelText(/^Minimum/)).toBeTruthy();
  });

  it('a save sends only what changed, never the unit', async () => {
    on();
    state.update.mockResolvedValue({ version: 2, changed: true });
    renderView('employee');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Cyan ink 700 ml' } });
    await save();
    const changes = state.update.mock.calls[0]?.[3] as Record<string, unknown>;
    expect(changes).toEqual({ name: 'Cyan ink 700 ml' });
  });

  it('turned off while editing: the form stays, and Save says a manager just turned it off', async () => {
    on();
    state.update.mockRejectedValue(new Error('PERMISSION_DENIED [403]'));
    const view = renderView('employee');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Cyan ink 700 ml' } });
    state.switches = {
      addItems: true,
      editItems: false,
      setStockLevels: true,
      addCustomFields: true,
      receiveDeliveries: true,
    };
    view.rerender(treeFor('employee'));
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeTruthy();
    await save();
    expect(screen.getByText('A manager has just turned this off for employees.')).toBeTruthy();
  });

  it('a manager keeps every field whatever the switches say', () => {
    on({ editItems: false, setStockLevels: false });
    renderView('manager');
    expect(screen.getByRole('combobox', { name: /^Unit/ })).toBeTruthy();
    expect(screen.getByLabelText(/^Minimum/)).toBeTruthy();
  });
});

describe('saving', () => {
  it('the form shows the stored values; no starting quantity; no change, no call', async () => {
    const { container } = renderView();
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('Black ink 700 ml');
    expect(screen.getByLabelText<HTMLInputElement>(/^Minimum/).value).toBe('4');
    expect(screen.queryByLabelText('Starting quantity')).toBeNull();
    // Edit keeps every field (D-119): no ×, no "Add field"; no "(optional)" on the item's fields,
    // and Name marked required. No Decimals: the unit decides (D-146).
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add field' })).toBeNull();
    expect(screen.queryByLabelText('Decimals')).toBeNull();
    for (const label of ['Order link', 'SKU', 'Description']) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    expect(screen.getByLabelText('Name').getAttribute('aria-required')).toBe('true');
    for (const label of container.querySelectorAll('label')) {
      expect(label.textContent).not.toContain('(optional)');
    }
    await expectNoAxeViolations(container);
    await save();
    expect(state.update).not.toHaveBeenCalled();
    expect(state.replace).toHaveBeenCalledWith(itemPage);
  });

  it('sends only what changed, with the version it was opened at', async () => {
    state.update.mockResolvedValue({ version: 6, changed: true });
    renderView();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Black ink, 700 ml' } });
    fireEvent.change(screen.getByLabelText(/^Minimum/), { target: { value: '' } });
    await save();
    expect(state.update).toHaveBeenCalledWith(
      C,
      ID,
      5,
      { name: 'Black ink, 700 ml', minQuantity: null },
      false,
    );
    expect(state.replace).toHaveBeenCalledWith(itemPage);
  });

  it('the order link (D-097): shown, changed, or cleared with null', async () => {
    state.update.mockResolvedValue({ version: 6, changed: true });
    state.data = ready({ orderLink: 'https://www.amazon.ca/dp/B0123' });
    const changed = renderView();
    const field = screen.getByLabelText<HTMLInputElement>('Order link');
    expect(field.value).toBe('https://www.amazon.ca/dp/B0123');
    fireEvent.change(field, { target: { value: 'https://shop.example.com/ink' } });
    await save();
    expect(state.update).toHaveBeenLastCalledWith(
      C,
      ID,
      5,
      { orderLink: 'https://shop.example.com/ink' },
      false,
    );
    changed.unmount();
    renderView();
    fireEvent.change(screen.getByLabelText('Order link'), { target: { value: ' ' } });
    await save();
    expect(state.update).toHaveBeenLastCalledWith(C, ID, 5, { orderLink: null }, false);
  });

  it('a unit change after recorded stock asks first, then saves with the confirmation', async () => {
    state.update
      .mockRejectedValueOnce(new Error('UNIT_CHANGE_NEEDS_CONFIRMATION [400]'))
      .mockResolvedValueOnce({ version: 6, changed: true });
    const { container } = renderView();
    fireEvent.change(screen.getByLabelText('Unit'), { target: { value: 'kg' } });
    await save();
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole('heading', { name: 'Change the unit to “kg”?' })).toBeTruthy();
    expect(dialog.getByText(/Quantities won’t be converted: 3 each will read 3 kg\./)).toBeTruthy();
    await expectNoAxeViolations(container);
    await act(async () => {
      fireEvent.click(dialog.getByRole('button', { name: 'Change the unit' }));
      await Promise.resolve();
    });
    expect(state.update).toHaveBeenLastCalledWith(
      C,
      ID,
      5,
      { unit: { label: 'kg' }, precision: 3 },
      true,
    );
    expect(state.replace).toHaveBeenCalledWith(itemPage);
  });

  it.each([
    [
      'STALE_VERSION',
      'Someone else changed this item while you were editing. Close it and open it again.',
    ],
    ['ITEM_ARCHIVED', 'This item was archived meanwhile. Restore it before editing.'],
    ['SKU_TAKEN', 'Another item already uses the SKU “INK-BK2”. Choose another SKU.'],
  ])('%s: a plain message', async (code, message) => {
    state.update.mockRejectedValue(new Error(`${code} [409]`));
    renderView();
    fireEvent.change(screen.getByLabelText('SKU'), { target: { value: 'INK-BK2' } });
    await save();
    expect(screen.getByRole('alert').textContent).toBe(message);
    expect(state.replace).not.toHaveBeenCalled();
  });
});

describe('custom fields (D-115)', () => {
  const field = (id: string, label: string, appliesTo?: 'all' | 'some') => ({
    id,
    field: {
      label,
      type: 'text',
      required: false,
      order: 0,
      status: 'active',
      ...(appliesTo === undefined ? {} : { appliesTo }),
      createdAt: ts,
      createdBy: 'aliceUid01',
      updatedAt: ts,
      version: 1,
    },
  });
  const VOLT = 'voltageAAAAAAAAAAAA1';
  const WATT = 'wattsAAAAAAAAAAAAAA1';

  it('a "some" field shows where the item has a value, and stays while it is cleared', async () => {
    state.update.mockResolvedValue({ version: 6 });
    const data = {
      ...ready({ custom: { [VOLT]: '12 V' } }),
      fields: [field(VOLT, 'Voltage', 'some'), field(WATT, 'Watts', 'some')],
    };
    state.data = data;
    renderView();
    expect(screen.getByLabelText(/^Voltage/)).toBeTruthy();
    expect(screen.queryByLabelText(/^Watts/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Add custom field' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Voltage/), { target: { value: '' } });
    expect(screen.getByLabelText(/^Voltage/)).toBeTruthy();
    await save();
    expect(state.update.mock.calls[0]?.[3]).toEqual({ custom: {} });
  });
});

describe('while the switches load (D-138)', () => {
  it('an employee sees the loading line, never "Only managers can edit items." first; a manager gets the form', () => {
    state.switches = undefined;
    const employee = renderView('employee');
    expect(screen.getByRole('status').textContent).toBe('Loading the item…');
    expect(screen.queryByText(EDIT_MESSAGES.managersOnly)).toBeNull();
    employee.unmount();
    renderView('manager');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeTruthy();
  });

  it('the switches lost while an employee edits (the company unreadable): no field button, the form stays', () => {
    state.switches = {
      ...{
        addItems: true,
        editItems: false,
        setStockLevels: true,
        addCustomFields: true,
        receiveDeliveries: true,
      },
      editItems: true,
    };
    const view = renderView('employee');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Cyan ink 700 ml' } });
    expect(screen.getByRole('button', { name: 'Add custom field' })).toBeTruthy();
    state.switches = undefined;
    view.rerender(treeFor('employee'));
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /^(Add custom field|Use an existing field)$/ }),
    ).toBeNull();
  });
});

describe('unit cost (D-136)', () => {
  const field = () => screen.getByLabelText<HTMLInputElement>('Unit cost');
  const describedBy = (element: HTMLElement) =>
    (element.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');

  it('a manager sees the stored cost with the currency symbol, and no line under it', async () => {
    cost.value = { state: 'ready', minor: 1250 };
    const { container } = renderView();
    expect(field().value).toBe('12.50');
    expect(field().closest('div')?.textContent).toContain('$');
    // The owner took the description off (after A3); screen readers still hear the currency.
    expect(describedBy(field()).trim()).toBe('In US dollars.');
    expect(container.textContent).not.toContain('What you pay for one');
    await expectNoAxeViolations(container);
  });

  it('the form waits for the cost, so a save can never clear one it has not seen', () => {
    cost.value = { state: 'loading' };
    renderView();
    expect(screen.getByRole('status').textContent).toContain('Loading the item…');
    expect(screen.queryByLabelText('Name')).toBeNull();
  });

  it('changed, it is sent in minor units; cleared, null; untouched, not at all', async () => {
    state.update.mockResolvedValue({ version: 6, changed: true });
    cost.value = { state: 'ready', minor: 1250 };
    const first = renderView();
    fireEvent.change(field(), { target: { value: '13' } });
    await save();
    expect(state.update).toHaveBeenLastCalledWith(C, ID, 5, { unitCost: 1300 }, false);
    first.unmount();
    const second = renderView();
    fireEvent.change(field(), { target: { value: '' } });
    await save();
    expect(state.update).toHaveBeenLastCalledWith(C, ID, 5, { unitCost: null }, false);
    second.unmount();
    renderView();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ink' } });
    await save();
    expect(state.update).toHaveBeenLastCalledWith(C, ID, 5, { name: 'Ink' }, false);
  });

  it.each([
    ['12,50', 'Enter an amount, like 12.50.'],
    ['12.505', 'Use at most 2 decimals.'],
    ['-1', 'It can’t be below 0.'],
    ['1000000.01', 'Use at most 1,000,000.00.'],
  ])('%s is refused with "%s", never rounded; nothing sent', async (typed, message) => {
    renderView();
    fireEvent.change(field(), { target: { value: typed } });
    await save();
    expect(state.update).not.toHaveBeenCalled();
    expect(describedBy(field())).toContain(message);
  });

  it('an employee who may edit never sees the field, never reads or sends a cost', async () => {
    state.switches = { ...state.switches, editItems: true, seeItemCosts: true };
    state.update.mockResolvedValue({ version: 6, changed: true });
    cost.value = { state: 'ready', minor: 1250 };
    renderView('employee');
    expect(screen.queryByLabelText('Unit cost')).toBeNull();
    expect(cost.enabled.some(Boolean)).toBe(false);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ink' } });
    await save();
    expect(state.update).toHaveBeenLastCalledWith(C, ID, 5, { name: 'Ink' }, false);
  });
});
