import type { CustomFieldDoc, FieldWithId, GetEntitlementResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';
import type { FieldsState } from '../queries/use-custom-fields';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const state = vi.hoisted(() => ({
  fields: { state: 'loading' },
  refresh: vi.fn(),
  api: {
    createCustomField: vi.fn(),
    updateCustomField: vi.fn(),
    archiveCustomField: vi.fn(),
    restoreCustomField: vi.fn(),
    deleteCustomField: vi.fn(),
  },
}));

vi.mock('../queries/use-custom-fields', () => ({ useCustomFields: () => state.fields }));
vi.mock('../api/custom-fields-client', () => state.api);

import { CustomFieldList } from './custom-field-list';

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
      version: 3,
      ...overrides,
    },
  };
}
const FINISH = field('finishAAAAAAAAAAAAA1', {
  label: 'Finish',
  type: 'select',
  options: [
    { id: 'optMatte', label: 'Matte', status: 'active' },
    { id: 'optGloss', label: 'Gloss', status: 'archived' },
  ],
});
const WIDTH = field('widthAAAAAAAAAAAAAA1', {
  label: 'Width (cm)',
  type: 'number',
  required: true,
  order: 1,
});
const OLD = field('oldAAAAAAAAAAAAAAAA1', { label: 'Old code', status: 'archived', order: 2 });

const ready = (active: FieldWithId[], archived: FieldWithId[] = []): FieldsState => ({
  state: 'ready',
  active,
  archived,
});
const entitlement = (accessMode: 'full' | 'read_only'): EntitlementState => ({
  state: 'ready',
  value: {
    accessMode,
    readOnlyReason: accessMode === 'read_only' ? ('trial' as const) : null,
    subscriptionStatus: accessMode === 'full' ? 'trialing' : 'trial_expired',
    trialEndsAt: Date.now(),
    showTrialBanner: false,
  } satisfies GetEntitlementResult,
});

function renderList(canWrite = true) {
  return render(
    <CompanyContext value={{ companyId: C, role: 'manager' }}>
      <EntitlementContext
        value={{
          entitlement: entitlement(canWrite ? 'full' : 'read_only'),
          refresh: state.refresh,
        }}
      >
        <CustomFieldList companyId={C} canWrite={canWrite} onEntitlementChange={state.refresh} />
      </EntitlementContext>
    </CompanyContext>,
  );
}

const dialog = () => screen.getByRole('dialog');
const inDialog = () => within(dialog());
const settle = async (fire: () => void) => {
  await act(async () => {
    fire();
    await Promise.resolve();
  });
};
const consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map((method) =>
  vi.spyOn(console, method as 'log').mockImplementation(() => undefined),
);

beforeEach(() => {
  state.fields = ready([FINISH, WIDTH], [OLD]);
  state.refresh.mockReset();
  for (const fn of Object.values(state.api)) fn.mockReset();
  for (const spy of consoleSpies) spy.mockClear();
});

describe('the list', () => {
  it('shows each field with its type, options and whether it is required', async () => {
    const { container } = renderList();
    const list = screen.getByRole('list', { name: 'Custom fields' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      expect.stringContaining('Choice list · 2 options, 1 archived'),
      expect.stringContaining('Number · Required for new items'),
    ]);
    expect(screen.getByText(/Up to 25 active fields \(2 in use\)/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Restore Old code' })).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('at 25 active fields, adding is replaced by a note', () => {
    state.fields = ready(
      Array.from({ length: 25 }, (_, i) =>
        field(`f${String(i).padStart(19, '0')}`, { label: `Field ${String(i)}`, order: i }),
      ),
    );
    renderList();
    expect(screen.queryByRole('button', { name: 'Add custom field' })).toBeNull();
    expect(
      screen.getByText('All 25 active fields are in use. Archive one to add another.'),
    ).toBeTruthy();
  });

  it('read-only: no actions', () => {
    renderList(false);
    expect(screen.queryByRole('button', { name: /^(Add|Edit|Archive|Restore)/ })).toBeNull();
  });
});

describe('adding', () => {
  it('a text field: label, type and required, no options', async () => {
    state.api.createCustomField.mockResolvedValue({ id: 'x'.repeat(20), created: true });
    renderList();
    fireEvent.click(screen.getByRole('button', { name: 'Add custom field' }));
    fireEvent.change(inDialog().getByLabelText('Name'), { target: { value: '  Colour ' } });
    fireEvent.click(inDialog().getByRole('switch', { name: 'Required for new items' }));
    await settle(() => {
      fireEvent.submit(inDialog().getByRole('button', { name: 'Add field' }));
    });
    expect(state.api.createCustomField).toHaveBeenCalledWith(C, expect.any(String), {
      label: 'Colour',
      type: 'text',
      required: true,
      appliesTo: 'all',
    });
    expect(screen.getByRole('status').textContent).toBe('Added “Colour”.');
  });

  it('two options with the same name ignoring case are refused before any call', async () => {
    renderList();
    fireEvent.click(screen.getByRole('button', { name: 'Add custom field' }));
    fireEvent.change(inDialog().getByLabelText('Name'), { target: { value: 'Finish 2' } });
    fireEvent.change(inDialog().getByLabelText('Type'), { target: { value: 'select' } });
    fireEvent.change(inDialog().getByLabelText('Option 1'), { target: { value: 'Matte' } });
    fireEvent.click(inDialog().getByRole('button', { name: 'Add option' }));
    fireEvent.change(inDialog().getByLabelText('Option 2'), { target: { value: ' MATTE ' } });
    fireEvent.submit(inDialog().getByRole('button', { name: 'Add field' }));
    expect(inDialog().getByText('Another option has this name.')).toBeTruthy();
    expect(inDialog().getByLabelText('Option 2').getAttribute('aria-invalid')).toBe('true');
    expect(state.api.createCustomField).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(document.activeElement).toBe(inDialog().getByLabelText('Option 2'));
    });
    // An unsaved option can be removed; then the field can be added.
    state.api.createCustomField.mockResolvedValue({ id: 'x'.repeat(20), created: true });
    fireEvent.click(inDialog().getByRole('button', { name: 'Remove MATTE' }));
    await settle(() => {
      fireEvent.submit(inDialog().getByRole('button', { name: 'Add field' }));
    });
    expect(state.api.createCustomField).toHaveBeenCalledWith(C, expect.any(String), {
      label: 'Finish 2',
      type: 'select',
      required: false,
      appliesTo: 'all',
      options: [
        {
          id: expect.stringMatching(/^[A-Za-z0-9]{8}$/) as unknown,
          label: 'Matte',
          status: 'active',
        },
      ],
    });
  });

  it.each([
    ['NAME_TAKEN', "There's already a custom field called “Finish”. Choose another name."],
    [
      'NAME_TAKEN_ARCHIVED',
      'An archived custom field already uses the name “Finish”. Restore it from Archived, or choose another name.',
    ],
    ['FIELD_LIMIT_REACHED', 'You can have up to 25 active custom fields. Archive one first.'],
  ])('%s is explained in the dialog', async (code, message) => {
    state.api.createCustomField.mockRejectedValue(new Error(`${code} [409]`));
    renderList();
    fireEvent.click(screen.getByRole('button', { name: 'Add custom field' }));
    fireEvent.change(inDialog().getByLabelText('Name'), { target: { value: 'Finish' } });
    await settle(() => {
      fireEvent.submit(inDialog().getByRole('button', { name: 'Add field' }));
    });
    expect(inDialog().getByRole('alert').textContent).toBe(message);
  });
});

describe('editing a choice list', () => {
  it('the type is shown but fixed; saved options archive or restore, never remove', async () => {
    const { container } = renderList();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Finish' }));
    const type = inDialog().getByLabelText('Type');
    expect(type.matches(':disabled')).toBe(true);
    expect(inDialog().getByText("A field's type can't be changed after it's added.")).toBeTruthy();
    expect(inDialog().getByRole('button', { name: 'Archive Matte' })).toBeTruthy();
    expect(inDialog().getByRole('button', { name: 'Restore Gloss' })).toBeTruthy();
    expect(inDialog().getByLabelText('Option 2 (archived)')).toBeTruthy();
    expect(inDialog().queryByRole('button', { name: /^Remove/ })).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('renaming the field and an option sends the same option IDs, so items keep their values', async () => {
    state.api.updateCustomField.mockResolvedValue({ version: 4, changed: true });
    renderList();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Finish' }));
    fireEvent.change(inDialog().getByLabelText('Name'), { target: { value: 'Surface' } });
    fireEvent.change(inDialog().getByLabelText('Option 1'), { target: { value: 'Flat' } });
    fireEvent.click(inDialog().getByRole('button', { name: 'Archive Flat' }));
    await settle(() => {
      fireEvent.submit(inDialog().getByRole('button', { name: 'Save' }));
    });
    expect(state.api.updateCustomField).toHaveBeenCalledWith(C, FINISH.id, 3, {
      label: 'Surface',
      options: [
        { id: 'optMatte', label: 'Flat', status: 'archived' },
        { id: 'optGloss', label: 'Gloss', status: 'archived' },
      ],
    });
    expect(screen.getByRole('status').textContent).toBe('Saved “Surface”.');
  });

  it('a stale version asks to close and try again', async () => {
    state.api.updateCustomField.mockRejectedValue(new Error('STALE_VERSION [409]'));
    renderList();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Width (cm)' }));
    fireEvent.click(inDialog().getByRole('switch', { name: 'Required for new items' }));
    await settle(() => {
      fireEvent.submit(inDialog().getByRole('button', { name: 'Save' }));
    });
    expect(state.api.updateCustomField).toHaveBeenCalledWith(C, WIDTH.id, 3, { required: false });
    expect(inDialog().getByRole('alert').textContent).toBe(
      'Someone else changed this custom field while you were editing. Close this and try again.',
    );
  });
});

describe('archive and restore', () => {
  it('archiving asks first and says items keep their values', async () => {
    state.api.archiveCustomField.mockResolvedValue({ changed: true });
    renderList();
    // Archive is in the row's "⋯" menu (D-157).
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Width (cm)' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(inDialog().getByText(/Items keep their values for it/)).toBeTruthy();
    await settle(() => {
      fireEvent.click(inDialog().getByRole('button', { name: 'Archive' }));
    });
    expect(state.api.archiveCustomField).toHaveBeenCalledWith(C, WIDTH.id);
    expect(screen.getByRole('status').textContent).toBe('Archived “Width (cm)”.');
  });

  it('restoring past 25 active is explained', async () => {
    state.api.restoreCustomField.mockRejectedValue(new Error('FIELD_LIMIT_REACHED [400]'));
    renderList();
    await settle(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Restore Old code' }));
    });
    expect(state.api.restoreCustomField).toHaveBeenCalledWith(C, OLD.id);
    expect(screen.getByRole('alert').textContent).toBe(
      'You can have up to 25 active custom fields. Archive one first.',
    );
  });
});

describe('deleting a field (D-210)', () => {
  it('Delete in the "⋯" menu asks first, says it is for good, then deletes', async () => {
    state.api.deleteCustomField.mockResolvedValue({ changed: true });
    renderList();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Width (cm)' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(inDialog().getByRole('heading').textContent).toBe('Delete “Width (cm)”?');
    expect(inDialog().getByText(/removed for good and can't be restored/)).toBeTruthy();
    expect(state.api.deleteCustomField).not.toHaveBeenCalled();
    await settle(() => {
      fireEvent.click(inDialog().getByRole('button', { name: 'Delete' }));
    });
    expect(state.api.deleteCustomField).toHaveBeenCalledWith(C, WIDTH.id);
    expect(screen.getByRole('status').textContent).toBe('Deleted “Width (cm)”.');
  });

  it('an archived field has Delete beside Restore; a field items use says to archive it', async () => {
    state.api.deleteCustomField.mockRejectedValue(new Error('FIELD_IN_USE [400]'));
    renderList();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Old code' }));
    await settle(() => {
      fireEvent.click(inDialog().getByRole('button', { name: 'Delete' }));
    });
    expect(state.api.deleteCustomField).toHaveBeenCalledWith(C, OLD.id);
    expect(screen.getByRole('alert').textContent).toBe(
      "Some items have a value for “Old code”, so it can't be deleted. Archive it instead to hide it.",
    );
  });

  it('read-only: no Delete', () => {
    renderList(false);
    expect(screen.queryByRole('button', { name: 'Delete Old code' })).toBeNull();
  });
});

describe('where a field shows (D-115)', () => {
  it('adding a field only some items have: it can’t be required, and is sent as "some"', async () => {
    state.api.createCustomField.mockResolvedValue({ id: 'x'.repeat(20), created: true });
    renderList();
    fireEvent.click(screen.getByRole('button', { name: 'Add custom field' }));
    const all = inDialog().getByRole('switch', { name: 'On all items' });
    const required = inDialog().getByRole('switch', { name: 'Required for new items' });
    expect((all as HTMLInputElement).checked).toBe(true);
    fireEvent.click(required);
    fireEvent.click(all);
    expect(required.matches(':disabled')).toBe(true);
    expect((required as HTMLInputElement).checked).toBe(false);
    expect(inDialog().getByText('Only a field on all items can be required.')).toBeTruthy();
    fireEvent.change(inDialog().getByLabelText('Name'), { target: { value: 'Voltage' } });
    await settle(() => {
      fireEvent.submit(inDialog().getByRole('button', { name: 'Add field' }));
    });
    expect(state.api.createCustomField).toHaveBeenCalledWith(C, expect.any(String), {
      label: 'Voltage',
      type: 'text',
      required: false,
      appliesTo: 'some',
    });
  });

  it('a required field moved to some items stops being required, in one change', async () => {
    state.api.updateCustomField.mockResolvedValue({ version: 4, changed: true });
    renderList();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Width (cm)' }));
    fireEvent.click(inDialog().getByRole('switch', { name: 'On all items' }));
    await settle(() => {
      fireEvent.submit(inDialog().getByRole('button', { name: 'Save' }));
    });
    expect(state.api.updateCustomField).toHaveBeenCalledWith(C, WIDTH.id, 3, {
      required: false,
      appliesTo: 'some',
    });
  });

  it('the list says when a field is only on items that have it', () => {
    state.fields = ready([field('voltAAAAAAAAAAAAAAA1', { label: 'Voltage', appliesTo: 'some' })]);
    renderList();
    expect(screen.getByText(/Only on items that have it/)).toBeTruthy();
  });
});
