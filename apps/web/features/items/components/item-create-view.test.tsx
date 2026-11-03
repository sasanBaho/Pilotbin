import type { CustomFieldDoc, GetEntitlementResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const CAT = 'categoryAAAAAAAAAAA1';
const NEW_CAT = 'categoryNNNNNNNNNNN9';
const FIELD = 'widthAAAAAAAAAAAAAA1';
const ts = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };

const state = vi.hoisted(() => ({
  data: { state: 'loading' },
  /** The live company header (D-135): its `switches`, or none (the defaults). */
  header: {
    name: null,
    timeZone: null,
    switches: undefined as Record<string, boolean> | undefined,
    currency: undefined as string | undefined,
  },
  replace: vi.fn(),
  createItem: vi.fn(),
  createEntry: vi.fn(),
  remember: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: state.replace }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../queries/use-item-form-data', () => ({
  useItemFormData: () => ({ data: state.data, reload: vi.fn() }),
}));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => state.header,
}));
vi.mock('../queries/reference-names', () => ({
  useReferenceNames: () => ({
    state: 'ready',
    names: {
      category: {
        [CAT]: { name: 'Ink', status: 'active' },
        categoryOLDOLDOLDOLD1: { name: 'Old', status: 'archived' },
      },
      supplier: { supplierAAAAAAAAAAA1: { name: 'Acme', status: 'active' } },
      location: {},
    },
  }),
  rememberReferenceName: state.remember,
}));
vi.mock('../api/items-client', () => ({ createItem: state.createItem }));
vi.mock('../../catalog/api/catalog-client', () => ({ createReferenceEntry: state.createEntry }));

import { CREATE_MESSAGES, ItemCreateView } from './item-create-view';

const ready = (fields: Array<{ id: string; field: Partial<CustomFieldDoc> }> = []) => ({
  state: 'ready',
  units: [
    { label: 'each', precision: 0 },
    { label: 'kg', precision: 3 },
  ],
  fields: fields.map(({ id, field }) => ({
    id,
    field: {
      type: 'text',
      required: false,
      order: 0,
      status: 'active',
      createdAt: ts,
      createdBy: 'aliceUid01',
      updatedAt: ts,
      version: 1,
      ...field,
    },
  })),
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
const DEFAULTS = {
  addItems: true,
  editItems: false,
  setStockLevels: true,
  addCustomFields: true,
  receiveDeliveries: true,
};
const tree = (role: 'manager' | 'employee' = 'manager', ent = entitlement('full')) => (
  <CompanyContext value={{ companyId: C, role }}>
    <EntitlementContext value={{ entitlement: ent, refresh: state.refresh }}>
      <ItemCreateView />
    </EntitlementContext>
  </CompanyContext>
);
const renderView = (role: 'manager' | 'employee' = 'manager', ent = entitlement('full')) =>
  render(tree(role, ent));
const type = (label: RegExp | string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};
const save = async () => {
  await act(async () => {
    fireEvent.submit(screen.getByRole('button', { name: 'Add item' }));
    await Promise.resolve();
  });
};

beforeEach(() => {
  state.header = {
    name: null,
    timeZone: null,
    switches: {
      addItems: true,
      editItems: false,
      setStockLevels: true,
      addCustomFields: true,
      receiveDeliveries: true,
    },
    currency: 'USD',
  };
  state.data = ready([{ id: FIELD, field: { label: 'Width', type: 'number', required: true } }]);
  state.replace.mockReset();
  state.createItem.mockReset();
  state.createEntry.mockReset();
  state.remember.mockReset();
  state.refresh.mockReset();
});

describe('who sees what', () => {
  it('an employee sets a minimum too (D-131); empty, it is not sent; no "Reorder up to" (D-137)', async () => {
    state.createItem.mockResolvedValue({ id: 'itemNEWNEWNEWNEWNEW1', created: true });
    const { container } = renderView('employee');
    expect(screen.getByLabelText(/^Minimum/)).toBeTruthy();
    expect(screen.queryByLabelText(/^Reorder up to/)).toBeNull();
    type('Name', 'Primer');
    type(/^Width/, '12');
    await expectNoAxeViolations(container);
    await save();
    expect(state.createItem).toHaveBeenCalledWith(C, expect.any(String), {
      name: 'Primer',
      categoryId: null,
      supplierId: null,
      locationId: null,
      unit: { label: 'each' },
      precision: 0,
      quantity: 0,
      minQuantity: null,
      custom: { [FIELD]: 12 },
    });
    expect(state.replace).toHaveBeenCalledWith(
      `/c/items/item/?item=itemNEWNEWNEWNEWNEW1&company=${C}`,
    );
  });

  it('the company switches decide for an employee, never for a manager (D-135)', () => {
    state.header = {
      ...state.header,
      switches: { ...DEFAULTS, setStockLevels: false, addCustomFields: false },
    };
    const employee = renderView('employee');
    expect(screen.queryByLabelText(/^Minimum/)).toBeNull();
    expect(screen.queryByLabelText(/^Reorder up to/)).toBeNull();
    // No field to create, and no existing "some" field to add: no button at all.
    expect(screen.queryByRole('button', { name: 'Add custom field' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Use an existing field' })).toBeNull();
    employee.unmount();
    renderView('manager');
    expect(screen.getByLabelText(/^Minimum/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add custom field' })).toBeTruthy();
  });

  it('live: a manager turning "Set low-stock levels" back on shows the fields without a reload', () => {
    state.header = { ...state.header, switches: { ...DEFAULTS, setStockLevels: false } };
    const view = renderView('employee');
    expect(screen.queryByLabelText(/^Minimum/)).toBeNull();
    state.header = { ...state.header, switches: { ...DEFAULTS, setStockLevels: true } };
    view.rerender(tree('employee'));
    expect(screen.getByLabelText(/^Minimum/)).toBeTruthy();
  });

  it('"Add items" off: an employee is told to ask a manager, with no form; a manager is not limited', () => {
    state.header = { ...state.header, switches: { ...DEFAULTS, addItems: false } };
    const employee = renderView('employee');
    expect(screen.getByText('Ask a manager to add items.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add item' })).toBeNull();
    employee.unmount();
    renderView('manager');
    expect(screen.getByRole('button', { name: 'Add item' })).toBeTruthy();
  });

  it('turned off while the form is filled in: the form stays, and Save says a manager just turned it off', async () => {
    state.createItem.mockRejectedValue(new Error('PERMISSION_DENIED [403]'));
    const view = renderView('employee');
    type('Name', 'Primer');
    type(/^Width/, '12');
    state.header = { ...state.header, switches: { ...DEFAULTS, addItems: false } };
    view.rerender(tree('employee'));
    expect(screen.getByRole('button', { name: 'Add item' })).toBeTruthy();
    await save();
    expect(screen.getByText('A manager has just turned this off for employees.')).toBeTruthy();
  });

  it('a permission refusal with the switch still on keeps the usual message', async () => {
    state.createItem.mockRejectedValue(new Error('PERMISSION_DENIED [403]'));
    renderView('employee');
    type('Name', 'Primer');
    type(/^Width/, '12');
    await save();
    expect(screen.queryByText('A manager has just turned this off for employees.')).toBeNull();
  });

  it('a manager sets the minimum; there is no "Reorder up to" to set (D-136, D-137)', async () => {
    state.createItem.mockResolvedValue({ id: 'itemNEWNEWNEWNEWNEW1', created: true });
    renderView('manager');
    type('Name', 'Primer');
    type(/^Width/, '12');
    type(/^Minimum/, '2');
    expect(screen.queryByLabelText(/^Reorder up to/)).toBeNull();
    await save();
    expect(state.createItem.mock.calls[0]?.[2]).toMatchObject({ minQuantity: 2 });
    expect(state.createItem.mock.calls[0]?.[2]).not.toHaveProperty('reorderTarget');
  });

  it('read-only, loading and a failed load', () => {
    const readOnly = renderView('manager', entitlement('read_only'));
    expect(screen.getByRole('alert').textContent).toBe(CREATE_MESSAGES.readOnly);
    expect(screen.queryByRole('button', { name: 'Add item' })).toBeNull();
    readOnly.unmount();
    state.data = { state: 'loading' };
    const loading = renderView();
    expect(screen.getByRole('status').textContent).toBe('Loading the form…');
    loading.unmount();
    state.data = { state: 'error' };
    renderView();
    expect(screen.getByRole('alert').textContent).toBe(CREATE_MESSAGES.loadFailed);
  });
});

describe('errors', () => {
  it('field errors sit under their fields, focus the first, and nothing is sent', async () => {
    const { container } = renderView();
    type('Starting quantity', '2.5');
    await save();
    expect(state.createItem).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Name').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Give the item a name.')).toBeTruthy();
    expect(screen.getByText('Use a whole number (this item has no decimals).')).toBeTruthy();
    expect(screen.getByText('Fill this in: it’s required for new items.')).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText('Name'));
    });
    await expectNoAxeViolations(container);
  });

  it.each([
    ['SKU_TAKEN', 'Another item already uses the SKU “PR-1”. Choose another SKU.'],
    [
      'SKU_TAKEN_ARCHIVED',
      'An archived item already uses the SKU “PR-1”. Restore that item, or choose another SKU.',
    ],
    [
      'PLAN_LIMIT_EXCEEDED',
      "Your plan's item limit is reached. Archive an item you no longer use first.",
    ],
    [
      'ENTRY_ARCHIVED',
      'A category, supplier or location you picked was archived meanwhile. Pick another.',
    ],
    [
      'STOCK_LEVELS_MANAGERS_ONLY',
      'A manager has turned off setting low-stock levels for employees.',
    ],
    ['INVALID_INPUT', 'Some details aren’t valid. Check the fields and try again.'],
  ])('%s: a plain message at the top, with focus', async (code, message) => {
    state.createItem.mockRejectedValue(new Error(`${code} [400]`));
    renderView();
    type('Name', 'Primer');
    type('SKU', 'PR-1');
    type(/^Width/, '1');
    await save();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(message);
    expect(document.activeElement).toBe(alert);
  });

  it('a double tap saves once; a retry after a failure keeps the same requestId', async () => {
    let finish: (value: unknown) => void = () => undefined;
    state.createItem
      .mockRejectedValueOnce(new Error('network'))
      .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    renderView();
    type('Name', 'Primer');
    type(/^Width/, '1');
    await save();
    expect(screen.getByRole('alert').textContent).toContain("That didn't work");
    const button = screen.getByRole('button', { name: 'Add item' });
    await act(async () => {
      fireEvent.submit(button);
      fireEvent.submit(button);
      await Promise.resolve();
    });
    expect(state.createItem).toHaveBeenCalledTimes(2);
    expect(state.createItem.mock.calls[0]?.[1]).toBe(state.createItem.mock.calls[1]?.[1]);
    await act(async () => {
      finish({ id: 'itemNEWNEWNEWNEWNEW1', created: false });
      await Promise.resolve();
    });
    expect(state.replace).toHaveBeenCalledTimes(1);
  });
});

describe('the order link (D-097)', () => {
  it('in More details after the SKU (D-130), optional, saying what it is for', () => {
    const { container } = renderView('employee');
    // The photo's file input (D-119, first on the form) has no visible label.
    const inputs = [...container.querySelectorAll('input:not([type="file"])')].map(
      (input) => container.querySelector(`label[for="${input.id}"]`)?.textContent,
    );
    expect(inputs[0]).toBe('Name');
    const more = screen.getByRole('group', { name: 'More details' });
    expect(
      [...more.querySelectorAll('input')]
        .map((input) => container.querySelector(`label[for="${input.id}"]`)?.textContent)
        .slice(0, 2),
    ).toEqual(['SKU', 'Order link']);
    const field = screen.getByLabelText('Order link');
    expect(field.getAttribute('type')).toBe('url');
    expect(field.getAttribute('maxlength')).toBeNull();
    expect(screen.getByText(/Where to order this when it runs out/).id).toBe(
      field.getAttribute('aria-describedby'),
    );
  });

  it('an employee sends it with a new item', async () => {
    state.createItem.mockResolvedValue({ id: 'itemNEWNEWNEWNEWNEW1', created: true });
    renderView('employee');
    type('Name', 'Primer');
    type('Order link', 'https://www.amazon.ca/dp/B0123');
    type(/^Width/, '1');
    await save();
    expect(state.createItem).toHaveBeenCalledWith(
      C,
      expect.any(String),
      expect.objectContaining({ orderLink: 'https://www.amazon.ca/dp/B0123' }),
    );
  });

  it('a javascript: address is refused under the field, with focus; nothing is sent', async () => {
    renderView();
    type('Name', 'Primer');
    type('Order link', 'javascript:alert(1)');
    type(/^Width/, '1');
    await save();
    expect(state.createItem).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        'Use a web address, like shop.example.com/item. Other kinds of links can’t be used.',
      ),
    ).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText('Order link'));
    });
  });
});

describe('the unit and the category', () => {
  it('"Other…" asks for a label and its decimal places; the item is sent with it', async () => {
    state.createItem.mockResolvedValue({ id: 'itemNEWNEWNEWNEWNEW1', created: true });
    const { container } = renderView();
    fireEvent.change(screen.getByLabelText('Unit'), { target: { value: '__other__' } });
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.submit(dialog.getByRole('button', { name: 'Use this unit' }));
    expect(dialog.getByText('Name the unit, like crate or sheet.')).toBeTruthy();
    await expectNoAxeViolations(container);
    fireEvent.change(dialog.getByLabelText('Unit name'), { target: { value: ' crate ' } });
    fireEvent.change(dialog.getByLabelText(/^Decimal places/), { target: { value: '1' } });
    fireEvent.submit(dialog.getByRole('button', { name: 'Use this unit' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByLabelText<HTMLSelectElement>('Unit').selectedOptions[0]?.textContent).toBe(
      'crate (new)',
    );
    type('Name', 'Crates of cups');
    type(/^Width/, '1');
    await save();
    expect(state.createItem.mock.calls[0]?.[2]).toMatchObject({
      unit: { other: { label: 'crate', precision: 1 } },
      precision: 1,
    });
  });

  it("no Decimals on a new item: it takes its unit's precision (D-119)", async () => {
    state.createItem.mockResolvedValue({ id: 'itemNEWNEWNEWNEWNEW1', created: true });
    renderView();
    expect(screen.queryByLabelText(/^Decimals/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Unit'), { target: { value: 'kg' } });
    type('Name', 'Sand');
    type(/^Width/, '1');
    await save();
    expect(state.createItem.mock.calls[0]?.[2]).toMatchObject({
      unit: { label: 'kg' },
      precision: 3,
    });
  });

  it('archived categories are not offered', () => {
    renderView();
    const options = [...screen.getByLabelText<HTMLSelectElement>('Category').options];
    expect(options.map((o) => o.textContent)).toEqual(['No category', 'Ink', 'New category…']);
  });

  it('"New category…" creates it, selects it, and keeps it in the session names', async () => {
    state.createEntry.mockResolvedValue({ id: NEW_CAT, created: true });
    renderView('employee');
    fireEvent.change(screen.getByLabelText('Category'), {
      target: { value: '__new__' },
    });
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Category name'), { target: { value: 'Paper' } });
    await act(async () => {
      fireEvent.submit(dialog.getByRole('button', { name: 'Add category' }));
      await Promise.resolve();
    });
    expect(state.createEntry).toHaveBeenCalledWith(C, expect.any(String), {
      kind: 'category',
      name: 'Paper',
    });
    expect(state.remember).toHaveBeenCalledWith(C, 'category', NEW_CAT, {
      name: 'Paper',
      status: 'active',
    });
    expect(screen.getByLabelText<HTMLSelectElement>('Category').value).toBe(NEW_CAT);
  });

  it('a taken category name is explained in the dialog', async () => {
    state.createEntry.mockRejectedValue(new Error('NAME_TAKEN_ARCHIVED [409]'));
    renderView();
    fireEvent.change(screen.getByLabelText('Category'), {
      target: { value: '__new__' },
    });
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Category name'), { target: { value: 'Old' } });
    await act(async () => {
      fireEvent.submit(dialog.getByRole('button', { name: 'Add category' }));
      await Promise.resolve();
    });
    expect(dialog.getByRole('alert').textContent).toBe(
      'An archived category already uses the name “Old”. A manager can restore it.',
    );
  });
});

describe('"New supplier…" and "New location…" (D-152)', () => {
  const NEW_SUP = 'supplierNEWNEWNEWNEW1';
  const choose = (label: string, value: string) => {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  };
  const add = async (button: string) => {
    await act(async () => {
      fireEvent.submit(within(screen.getByRole('dialog')).getByRole('button', { name: button }));
      await Promise.resolve();
    });
  };

  it('managers: each dropdown ends with its own "New …" option; employees get neither', () => {
    const manager = renderView('manager');
    const optionsOf = (label: string) =>
      [...screen.getByLabelText<HTMLSelectElement>(label).options].map((o) => o.textContent);
    expect(optionsOf('Supplier')).toEqual(['No supplier', 'Acme', 'New supplier…']);
    expect(optionsOf('Location')).toEqual(['No location', 'New location…']);
    manager.unmount();
    renderView('employee');
    expect(optionsOf('Supplier')).toEqual(['No supplier', 'Acme']);
    expect(optionsOf('Location')).toEqual(['No location']);
    // "New category…" is unchanged: every member (D-077).
    expect(optionsOf('Category')).toContain('New category…');
  });

  it("opens the Catalog's dialog with every supplier field; saves, selects it, keeps the rest", async () => {
    state.createEntry.mockResolvedValue({ id: NEW_SUP, created: true });
    renderView();
    type('Name', 'Blue ink');
    choose('Supplier', '__new__');
    const dialog = within(screen.getByRole('dialog', { name: 'Add a supplier' }));
    for (const label of [/^Name/, /^Contact name/, /^Email/, /^Phone/, /^Notes/]) {
      expect(dialog.getByLabelText(label)).toBeTruthy();
    }
    fireEvent.change(dialog.getByLabelText(/^Name/), { target: { value: 'Bolt' } });
    fireEvent.change(dialog.getByLabelText(/^Email/), { target: { value: 'orders@bolt.test' } });
    await add('Add supplier');
    expect(state.createEntry).toHaveBeenCalledWith(C, expect.any(String), {
      kind: 'supplier',
      name: 'Bolt',
      email: 'orders@bolt.test',
    });
    expect(state.remember).toHaveBeenCalledWith(C, 'supplier', NEW_SUP, {
      name: 'Bolt',
      status: 'active',
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    const supplier = screen.getByLabelText<HTMLSelectElement>('Supplier');
    expect(supplier.value).toBe(NEW_SUP);
    expect([...supplier.options].map((o) => o.textContent)).toContain('Bolt');
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('Blue ink');
  });

  it('a location: its two fields; saved and selected', async () => {
    state.createEntry.mockResolvedValue({ id: 'locationNEWNEWNEWNEW1', created: true });
    renderView();
    choose('Location', '__new__');
    const dialog = within(screen.getByRole('dialog', { name: 'Add a location' }));
    expect(dialog.getAllByRole('textbox')).toHaveLength(2);
    fireEvent.change(dialog.getByLabelText(/^Name/), { target: { value: 'Back room' } });
    await add('Add location');
    expect(state.createEntry).toHaveBeenCalledWith(C, expect.any(String), {
      kind: 'location',
      name: 'Back room',
    });
    expect(screen.getByLabelText<HTMLSelectElement>('Location').value).toBe(
      'locationNEWNEWNEWNEW1',
    );
  });

  it('Cancel changes nothing: the dropdown keeps its previous value', () => {
    renderView();
    choose('Supplier', 'supplierAAAAAAAAAAA1');
    choose('Supplier', '__new__');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByLabelText<HTMLSelectElement>('Supplier').value).toBe('supplierAAAAAAAAAAA1');
    expect(state.createEntry).not.toHaveBeenCalled();
  });

  it.each([
    ['NAME_TAKEN [409]', "There's already a supplier called “Acme”. Choose another name."],
    [
      'NAME_TAKEN_ARCHIVED [409]',
      'An archived supplier already uses the name “Acme”. Restore it from Archived, or choose another name.',
    ],
    ['offline', "That didn't work. Check your connection and try again."],
  ])("%s: the server's message, and the dialog stays open", async (error, message) => {
    state.createEntry.mockRejectedValue(new Error(error));
    renderView();
    choose('Supplier', '__new__');
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText(/^Name/), { target: { value: 'Acme' } });
    await add('Add supplier');
    expect(dialog.getByRole('alert').textContent).toBe(message);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByLabelText<HTMLSelectElement>('Supplier').value).toBe('');
  });

  it('a company that became read-only meanwhile: said, and the page reads its access again', async () => {
    state.createEntry.mockRejectedValue(new Error('ENTITLEMENT_READ_ONLY [403]'));
    renderView();
    choose('Location', '__new__');
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText(/^Name/), { target: { value: 'Shed' } });
    await add('Add location');
    expect(dialog.getByRole('alert')).toBeTruthy();
    expect(state.refresh).toHaveBeenCalled();
  });
});

describe('while the switches load (D-138)', () => {
  it('an employee sees the loading line, never "Ask a manager" first; a manager gets the form', () => {
    state.header = { name: null, timeZone: null, switches: undefined, currency: 'USD' };
    const employee = renderView('employee');
    expect(screen.getByRole('status').textContent).toBe('Loading the form…');
    expect(screen.queryByText('Ask a manager to add items.')).toBeNull();
    employee.unmount();
    renderView('manager');
    expect(screen.getByRole('button', { name: 'Add item' })).toBeTruthy();
    expect(screen.getByLabelText(/^Minimum/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add custom field' })).toBeTruthy();
  });
});

describe('unit cost on Add item (D-136)', () => {
  it('a manager types a cost: sent in minor units; blank sends none', async () => {
    state.createItem.mockResolvedValue({ id: 'itemNEWNEWNEWNEWNEW1', created: true });
    const first = renderView('manager');
    expect(screen.getByLabelText('Unit cost')).toBeTruthy();
    type('Name', 'Primer');
    type(/^Width/, '12');
    type('Unit cost', '1,234.5');
    await save();
    expect(state.createItem.mock.calls[0]?.[2]).toMatchObject({ unitCost: 123_450 });
    first.unmount();
    renderView('manager');
    type('Name', 'Primer');
    type(/^Width/, '12');
    await save();
    expect(state.createItem.mock.calls[1]?.[2]).not.toHaveProperty('unitCost');
  });

  it('CAD shows its own symbol, CA$', () => {
    state.header = { ...state.header, currency: 'CAD' };
    renderView('manager');
    expect(screen.getByLabelText('Unit cost').closest('div')?.textContent).toContain('CA$');
  });

  it('an employee never sees the field and never sends a cost, whatever the switches', async () => {
    state.header = {
      ...state.header,
      switches: { ...(state.header.switches ?? {}), seeItemCosts: true },
    };
    state.createItem.mockResolvedValue({ id: 'itemNEWNEWNEWNEWNEW1', created: true });
    renderView('employee');
    expect(screen.queryByLabelText('Unit cost')).toBeNull();
    type('Name', 'Primer');
    type(/^Width/, '12');
    await save();
    expect(state.createItem.mock.calls[0]?.[2]).not.toHaveProperty('unitCost');
  });
});
