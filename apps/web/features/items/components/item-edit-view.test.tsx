import type { GetEntitlementResult, ItemDoc } from '@pilotbin/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ID = 'itemAAAAAAAAAAAAAAA1';
const ts = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };

const state = vi.hoisted(() => ({
  data: { state: 'loading' },
  replace: vi.fn(),
  update: vi.fn(),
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
  switches: {
    addItems: true,
    editItems: false,
    setStockLevels: true,
    addCustomFields: true,
    receiveDeliveries: true,
  },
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
  state.data = ready();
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

describe('saving', () => {
  it('the form shows the stored values; no starting quantity; no change, no call', async () => {
    const { container } = renderView();
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('Black ink 700 ml');
    expect(screen.getByLabelText<HTMLInputElement>(/^Minimum/).value).toBe('4');
    expect(screen.queryByLabelText('Starting quantity')).toBeNull();
    // Edit keeps every field (D-119): no ×, no "Add field", Decimals still here; no "(optional)"
    // on the item's fields, and Name marked required.
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add field' })).toBeNull();
    expect(screen.getByLabelText('Decimals')).toBeTruthy();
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
