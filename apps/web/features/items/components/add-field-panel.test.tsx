import type { CustomFieldDoc, FieldWithId, GetEntitlementResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';
import type { FormData } from '../queries/use-item-form-data';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ts = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };

function field(id: string, overrides: Partial<CustomFieldDoc>): FieldWithId {
  return {
    id,
    field: {
      label: 'Field',
      type: 'text',
      required: false,
      order: 0,
      status: 'active',
      createdAt: ts,
      createdBy: 'aliceUid01',
      updatedAt: ts,
      version: 1,
      ...overrides,
    },
  };
}

const COLOUR = field('colourAAAAAAAAAAAAA1', { label: 'Colour', order: 0 });
const LEGACY = field('legacyAAAAAAAAAAAAA1', { label: 'Bin', order: 1 }); // no appliesTo: all
const VOLTAGE = field('voltageAAAAAAAAAAAA1', { label: 'Voltage', appliesTo: 'some', order: 2 });
const WATTS = field('wattsAAAAAAAAAAAAAA1', { label: 'Watts', appliesTo: 'some', order: 3 });
const NEW_ID = 'newFieldAAAAAAAAAAA1';

const state = vi.hoisted(() => ({
  fields: [] as FieldWithId[],
  created: null as FieldWithId | null,
  read: vi.fn(),
  replace: vi.fn(),
  createItem: vi.fn(),
  createCustomField: vi.fn(),
  /** The live company switches (D-135); undefined is the defaults. */
  switches: undefined as Record<string, boolean> | undefined,
}));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: null, timeZone: null, switches: state.switches }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: state.replace }),
  useSearchParams: () => new URLSearchParams(),
}));
// The real hook's shape: addField reads the new field and adds it to the form's fields.
vi.mock('../queries/use-item-form-data', () => ({
  useItemFormData: () => {
    const [data, setData] = useState<FormData>({
      state: 'ready',
      units: [{ label: 'each', precision: 0 }],
      fields: state.fields,
    });
    const addField = async (id: string) => {
      state.read(id);
      const entry = state.created;
      if (entry !== null) {
        setData((d) => (d.state === 'ready' ? { ...d, fields: [...d.fields, entry] } : d));
      }
      return Promise.resolve(entry);
    };
    return { data, reload: vi.fn(), addField };
  },
}));
vi.mock('../queries/reference-names', () => ({
  useReferenceNames: () => ({
    state: 'ready',
    names: { category: {}, supplier: {}, location: {} },
  }),
  rememberReferenceName: vi.fn(),
}));
vi.mock('../api/items-client', () => ({ createItem: state.createItem }));
vi.mock('../../catalog/api/catalog-client', () => ({ createReferenceEntry: vi.fn() }));
vi.mock('../../catalog/api/custom-fields-client', () => ({
  createCustomField: state.createCustomField,
}));

import { ADD_FIELD_MESSAGES } from './add-field-panel';
import { ItemCreateView } from './item-create-view';

const entitlement: EntitlementState = {
  state: 'ready',
  value: {
    accessMode: 'full',
    readOnlyReason: null,
    subscriptionStatus: 'trialing',
    trialEndsAt: Date.now(),
    showTrialBanner: false,
  } satisfies GetEntitlementResult,
};
const renderView = (role: 'manager' | 'employee' = 'manager') =>
  render(
    <CompanyContext value={{ companyId: C, role }}>
      <EntitlementContext value={{ entitlement, refresh: vi.fn() }}>
        <ItemCreateView />
      </EntitlementContext>
    </CompanyContext>,
  );
// The SKU, order link, description and custom fields sit in More details (D-130).
const itemCard = () => screen.getByRole('group', { name: 'More details' });
const labels = () =>
  [...itemCard().querySelectorAll('label')].map((l) => l.textContent.replace(/ \(.*/, ''));
const openPanel = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Add custom field' }));
  return within(screen.getByRole('dialog'));
};
const settle = async (fire: () => void) => {
  await act(async () => {
    fire();
    await Promise.resolve();
    await Promise.resolve();
  });
};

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
  state.fields = [COLOUR, LEGACY, VOLTAGE, WATTS];
  state.created = null;
  state.read.mockReset();
  state.replace.mockReset();
  state.createItem.mockReset();
  state.createCustomField.mockReset();
});

describe('the fields on the form', () => {
  it('sit under the description, in order: fields on all items (and those with no setting) only', () => {
    renderView();
    expect(labels()).toEqual(['SKU', 'Order link', 'Description', 'Colour', 'Bin']);
    expect(screen.queryByRole('group', { name: 'Custom fields' })).toBeNull();
  });

  it('an employee sees the same fields, and the button too (D-131)', async () => {
    const { container } = renderView('employee');
    expect(labels()).toEqual(['SKU', 'Order link', 'Description', 'Colour', 'Bin']);
    expect(screen.getByRole('button', { name: 'Add custom field' })).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('a manager has the button, after the fields', () => {
    renderView();
    const button = screen.getByRole('button', { name: 'Add custom field' });
    const bin = screen.getByLabelText(/^Bin/);
    expect(bin.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(itemCard().contains(button)).toBe(true);
  });
});

describe('use an existing field', () => {
  it('lists the active "some" fields not on the item; picking one shows it, focused', async () => {
    const { baseElement } = renderView();
    const panel = openPanel();
    expect(
      panel.getByRole<HTMLInputElement>('radio', { name: ADD_FIELD_MESSAGES.useExisting }).checked,
    ).toBe(true);
    const list = panel.getByRole('list', { name: 'Fields to add' });
    expect(
      within(list)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['VoltageText', 'WattsText']);
    await expectNoAxeViolations(baseElement);
    fireEvent.click(panel.getByRole('button', { name: /^Voltage/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(labels()).toContain('Voltage');
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText(/^Voltage/));
    });

    // Already on the item: not offered again. Cleared, it stays.
    const again = openPanel();
    expect(
      within(again.getByRole('list', { name: 'Fields to add' }))
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['WattsText']);
    fireEvent.click(again.getByRole('button', { name: 'Cancel' }));
    fireEvent.change(screen.getByLabelText(/^Voltage/), { target: { value: '12 V' } });
    fireEvent.change(screen.getByLabelText(/^Voltage/), { target: { value: '' } });
    expect(labels()).toContain('Voltage');
  });

  it('none left to add: says so, and opens on "Create a new field"', () => {
    state.fields = [COLOUR, VOLTAGE];
    renderView();
    let panel = openPanel();
    fireEvent.click(panel.getByRole('button', { name: /^Voltage/ }));
    panel = openPanel();
    expect(
      panel.getByRole<HTMLInputElement>('radio', { name: ADD_FIELD_MESSAGES.createNew }).checked,
    ).toBe(true);
    fireEvent.click(panel.getByRole('radio', { name: ADD_FIELD_MESSAGES.useExisting }));
    expect(panel.getByText(ADD_FIELD_MESSAGES.noneToUse)).toBeTruthy();
  });

  it('its value is sent with the item', async () => {
    state.createItem.mockResolvedValue({ id: 'itemNEWNEWNEWNEWNEW1', created: true });
    renderView();
    fireEvent.click(openPanel().getByRole('button', { name: /^Watts/ }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Lamp' } });
    fireEvent.change(screen.getByLabelText(/^Watts/), { target: { value: '60' } });
    await settle(() => {
      fireEvent.submit(screen.getByRole('button', { name: 'Add item' }));
    });
    expect(state.createItem.mock.calls[0]?.[2]).toMatchObject({ custom: { [WATTS.id]: '60' } });
  });
});

describe('create a new field', () => {
  const choose = () => {
    const panel = openPanel();
    fireEvent.click(panel.getByRole('radio', { name: ADD_FIELD_MESSAGES.createNew }));
    return panel;
  };

  it('label, type and the all-items box (unticked); says it is company-wide at once', async () => {
    const { baseElement } = renderView();
    const panel = choose();
    expect(panel.getByText(ADD_FIELD_MESSAGES.companyWide)).toBeTruthy();
    const box = panel.getByRole('checkbox', { name: ADD_FIELD_MESSAGES.allItems });
    expect((box as HTMLInputElement).checked).toBe(false);
    expect(
      within(panel.getByLabelText('Type'))
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toHaveLength(5);
    fireEvent.change(panel.getByLabelText('Type'), { target: { value: 'select' } });
    expect(panel.getByLabelText('Option 1')).toBeTruthy();
    await expectNoAxeViolations(baseElement);
  });

  it('unticked: created as "some", then shown in the form, focused, for its value', async () => {
    state.createCustomField.mockResolvedValue({ id: NEW_ID, created: true });
    state.created = field(NEW_ID, { label: 'Serial', appliesTo: 'some', order: 4 });
    renderView();
    const panel = choose();
    fireEvent.change(panel.getByLabelText('Name'), { target: { value: ' Serial ' } });
    await settle(() => {
      fireEvent.submit(panel.getByRole('button', { name: 'Create field' }));
    });
    expect(state.createCustomField).toHaveBeenCalledWith(C, expect.any(String), {
      label: 'Serial',
      type: 'text',
      required: false,
      appliesTo: 'some',
    });
    expect(state.read).toHaveBeenCalledWith(NEW_ID);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(labels()).toContain('Serial');
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText(/^Serial/));
    });
  });

  it('ticked: created as "all"', async () => {
    state.createCustomField.mockResolvedValue({ id: NEW_ID, created: true });
    state.created = field(NEW_ID, { label: 'Serial', appliesTo: 'all', order: 4 });
    renderView();
    const panel = choose();
    fireEvent.change(panel.getByLabelText('Name'), { target: { value: 'Serial' } });
    fireEvent.click(panel.getByRole('checkbox', { name: ADD_FIELD_MESSAGES.allItems }));
    await settle(() => {
      fireEvent.submit(panel.getByRole('button', { name: 'Create field' }));
    });
    expect(state.createCustomField.mock.calls[0]?.[2]).toMatchObject({ appliesTo: 'all' });
  });

  it('Required (managers): ticking it turns "all items" on and locks it, with why', async () => {
    const { baseElement } = renderView();
    const panel = choose();
    const required = panel.getByRole('checkbox', { name: ADD_FIELD_MESSAGES.required });
    const all = panel.getByRole<HTMLInputElement>('checkbox', {
      name: ADD_FIELD_MESSAGES.allItems,
    });
    expect((required as HTMLInputElement).checked).toBe(false);
    expect(panel.getByText(ADD_FIELD_MESSAGES.requiredHint)).toBeTruthy();
    expect(all.checked).toBe(false);
    expect(all.disabled).toBe(false);
    fireEvent.click(required);
    expect(all.checked).toBe(true);
    expect(all.disabled).toBe(true);
    expect(all.getAttribute('aria-describedby')).not.toBeNull();
    expect(panel.getByText(ADD_FIELD_MESSAGES.allItemsLocked)).toBeTruthy();
    await expectNoAxeViolations(baseElement);
    // Unticked again: "all items" stays as it is, and can be changed.
    fireEvent.click(required);
    expect(all.checked).toBe(true);
    expect(all.disabled).toBe(false);
    expect(panel.getByText(ADD_FIELD_MESSAGES.allItemsHint)).toBeTruthy();
  });

  it('Required: created as required on all items, then this new item needs its value', async () => {
    state.createCustomField.mockResolvedValue({ id: NEW_ID, created: true });
    state.created = field(NEW_ID, {
      label: 'Serial',
      appliesTo: 'all',
      required: true,
      order: 4,
    });
    renderView();
    const panel = choose();
    fireEvent.change(panel.getByLabelText('Name'), { target: { value: 'Serial' } });
    fireEvent.click(panel.getByRole('checkbox', { name: ADD_FIELD_MESSAGES.required }));
    await settle(() => {
      fireEvent.submit(panel.getByRole('button', { name: 'Create field' }));
    });
    expect(state.createCustomField).toHaveBeenCalledWith(C, expect.any(String), {
      label: 'Serial',
      type: 'text',
      required: true,
      appliesTo: 'all',
    });
    // On the form, marked required; Add item is refused until it has a value.
    const input = screen.getByLabelText(/^Serial/);
    expect(input.getAttribute('aria-required')).toBe('true');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Drill' } });
    await settle(() => {
      fireEvent.submit(screen.getByRole('button', { name: 'Add item' }));
    });
    expect(state.createItem).not.toHaveBeenCalled();
    expect(screen.getByText('Fill this in: it’s required for new items.')).toBeTruthy();
  });

  it('an employee creating a field (switch on) has no Required box', () => {
    renderView('employee');
    const panel = choose();
    expect(panel.queryByRole('checkbox', { name: ADD_FIELD_MESSAGES.required })).toBeNull();
    const all = panel.getByRole<HTMLInputElement>('checkbox', {
      name: ADD_FIELD_MESSAGES.allItems,
    });
    expect(all.disabled).toBe(false);
  });

  it('a double tap creates one field, with one request ID per opened panel', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    state.createCustomField.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    state.created = field(NEW_ID, { label: 'Serial', appliesTo: 'some', order: 4 });
    renderView();
    const panel = choose();
    fireEvent.change(panel.getByLabelText('Name'), { target: { value: 'Serial' } });
    const create = panel.getByRole('button', { name: 'Create field' });
    fireEvent.submit(create);
    fireEvent.submit(create);
    expect(state.createCustomField).toHaveBeenCalledTimes(1);
    await settle(() => {
      resolve({ id: NEW_ID, created: true });
    });
    expect(state.read).toHaveBeenCalledTimes(1);
  });

  it('a retry after a failure keeps the request ID; a new panel gets a new one', async () => {
    state.createCustomField.mockRejectedValueOnce(new Error('internal [500]'));
    state.createCustomField.mockRejectedValueOnce(new Error('NAME_TAKEN [409]'));
    renderView();
    let panel = choose();
    fireEvent.change(panel.getByLabelText('Name'), { target: { value: 'Colour' } });
    await settle(() => {
      fireEvent.submit(panel.getByRole('button', { name: 'Create field' }));
    });
    await settle(() => {
      fireEvent.submit(panel.getByRole('button', { name: 'Create field' }));
    });
    expect(panel.getByRole('alert').textContent).toBe(
      "There's already a custom field called “Colour”. Choose another name.",
    );
    const [first, second] = state.createCustomField.mock.calls.map((c) => c[1] as string);
    expect(second).toBe(first);
    fireEvent.click(panel.getByRole('button', { name: 'Cancel' }));
    state.createCustomField.mockRejectedValueOnce(new Error('NAME_TAKEN [409]'));
    panel = choose();
    fireEvent.change(panel.getByLabelText('Name'), { target: { value: 'Colour' } });
    await settle(() => {
      fireEvent.submit(panel.getByRole('button', { name: 'Create field' }));
    });
    expect(state.createCustomField.mock.calls[2]?.[1]).not.toBe(first);
  });

  it('a blank name is refused before any call', async () => {
    renderView();
    const panel = choose();
    await settle(() => {
      fireEvent.submit(panel.getByRole('button', { name: 'Create field' }));
    });
    expect(state.createCustomField).not.toHaveBeenCalled();
    expect(panel.getByLabelText('Name').getAttribute('aria-invalid')).toBe('true');
  });
});

describe('a value only in the draft (a copy, D-098)', () => {
  it('a "some" field with a copied value shows, and stays while it is cleared', async () => {
    const { ItemForm } = await import('./item-form');
    const { emptyDraft } = await import('../item-form');
    function Harness() {
      const [draft, setDraft] = useState({
        ...emptyDraft({ label: 'each', precision: 0 }),
        custom: { [VOLTAGE.id]: '12 V' },
      });
      return (
        <ItemForm
          companyId={C}
          creating
          units={[{ label: 'each', precision: 0 }]}
          fields={[COLOUR, VOLTAGE, WATTS]}
          names={null}
          draft={draft}
          errors={{}}
          canSetLevels
          busy={false}
          failure={null}
          submitLabel="Add item"
          cancelHref="/"
          onEdit={(patch) => {
            setDraft((d) => ({ ...d, ...patch }));
          }}
          onSubmit={() => undefined}
        />
      );
    }
    render(<Harness />);
    expect(labels()).toEqual(['SKU', 'Order link', 'Description', 'Colour', 'Voltage']);
    fireEvent.change(screen.getByLabelText(/^Voltage/), { target: { value: '' } });
    expect(labels()).toContain('Voltage');
  });
});

describe('"Add custom fields" off for employees (D-135)', () => {
  const OFF = {
    addItems: true,
    editItems: false,
    setStockLevels: true,
    addCustomFields: false,
    receiveDeliveries: true,
  };

  it('the button says "Use an existing field" and the panel offers only those; no creating', async () => {
    state.switches = OFF;
    renderView('employee');
    expect(screen.queryByRole('button', { name: 'Add custom field' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Use an existing field' }));
    const panel = within(screen.getByRole('dialog', { name: 'Use an existing field' }));
    expect(panel.queryByRole('radio')).toBeNull();
    expect(panel.queryByText(ADD_FIELD_MESSAGES.createNew)).toBeNull();
    expect(panel.queryByLabelText('Name')).toBeNull();
    await settle(() => {
      fireEvent.click(panel.getByRole('button', { name: /Voltage/ }));
    });
    expect(labels()).toContain('Voltage');
  });

  it('nothing left to use: no button at all', () => {
    state.switches = OFF;
    state.fields = [COLOUR, LEGACY];
    renderView('employee');
    expect(screen.queryByRole('button', { name: 'Use an existing field' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add custom field' })).toBeNull();
  });

  it('a manager still creates fields', () => {
    state.switches = OFF;
    renderView('manager');
    expect(screen.getByRole('button', { name: 'Add custom field' })).toBeTruthy();
  });

  it('turned off while creating: the create says a manager just turned it off', async () => {
    state.createCustomField.mockRejectedValue(new Error('PERMISSION_DENIED [403]'));
    const view = renderView('employee');
    const panel = openPanel();
    fireEvent.click(panel.getByRole('radio', { name: ADD_FIELD_MESSAGES.createNew }));
    fireEvent.change(panel.getByLabelText('Name'), { target: { value: 'Batch' } });
    state.switches = OFF;
    view.rerender(
      <CompanyContext value={{ companyId: C, role: 'employee' }}>
        <EntitlementContext value={{ entitlement, refresh: vi.fn() }}>
          <ItemCreateView />
        </EntitlementContext>
      </CompanyContext>,
    );
    // The open panel keeps its create form until Save (§8.2).
    await settle(() => {
      fireEvent.submit(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Create field' }),
      );
    });
    expect(screen.getByText('A manager has just turned this off for employees.')).toBeTruthy();
  });
});

describe('while the switches are not known (D-138)', () => {
  it('a form already being filled in shows no field button (neither kind) until they are', () => {
    // A fresh element each time: React skips an identical one, and the switches would go unread.
    const tree = () => (
      <CompanyContext value={{ companyId: C, role: 'employee' }}>
        <EntitlementContext value={{ entitlement, refresh: vi.fn() }}>
          <ItemCreateView />
        </EntitlementContext>
      </CompanyContext>
    );
    const view = render(tree());
    fireEvent.change(screen.getByLabelText('Name', { exact: true }), {
      target: { value: 'Primer' },
    });
    expect(screen.getByRole('button', { name: 'Add custom field' })).toBeTruthy();
    // The company can't be read now: nothing switchable, but the form stays.
    state.switches = undefined;
    view.rerender(tree());
    expect(screen.getByRole('button', { name: 'Add item' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add custom field' })).toBeNull();
    // Fields some items have are there to use, so only the not-known rule hides this one.
    expect(screen.queryByRole('button', { name: 'Use an existing field' })).toBeNull();
  });
});
