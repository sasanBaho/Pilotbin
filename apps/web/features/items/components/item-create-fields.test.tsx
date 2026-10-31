import type { CustomFieldDoc, GetEntitlementResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const CAT = 'categoryAAAAAAAAAAA1';
const FIELD = 'widthAAAAAAAAAAAAAA1';
const ts = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };

const state = vi.hoisted(() => ({
  data: { state: 'loading' },
  replace: vi.fn(),
  createItem: vi.fn(),
  createEntry: vi.fn(),
  remember: vi.fn(),
}));

vi.mock('../../auth/auth-provider', () => ({
  useAuth: () => ({ status: 'signed_in', user: { uid: 'bobUid' }, emailVerified: true }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: state.replace }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../queries/use-item-form-data', () => ({
  useItemFormData: () => ({ data: state.data, reload: vi.fn() }),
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

import { removedFieldsKey } from '../queries/use-removed-fields';
import { ItemCreateView } from './item-create-view';

const ready = (fields: Array<{ id: string; field: Partial<CustomFieldDoc> }> = []) => ({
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
const renderView = (role: 'manager' | 'employee' = 'manager', ent = entitlement('full')) =>
  render(
    <CompanyContext value={{ companyId: C, role }}>
      <EntitlementContext value={{ entitlement: ent, refresh: vi.fn() }}>
        <ItemCreateView />
      </EntitlementContext>
    </CompanyContext>,
  );
const type = (label: RegExp | string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};
const save = async () => {
  await act(async () => {
    fireEvent.submit(screen.getByRole('button', { name: 'Add item' }));
    await Promise.resolve();
  });
};

const NOTE = 'noteAAAAAAAAAAAAAAA1';
const KEY = removedFieldsKey('bobUid', C);
const remove = (label: string) => {
  fireEvent.click(screen.getByRole('button', { name: `Remove ${label}` }));
};
const addFieldMenu = () => screen.queryByRole('button', { name: 'Add field' });

beforeEach(() => {
  localStorage.clear();
  state.data = ready([
    { id: FIELD, field: { label: 'Width', type: 'number', required: true, order: 0 } },
    { id: NOTE, field: { label: 'Note', type: 'text', required: false, order: 1 } },
  ]);
  state.replace.mockReset();
  state.createItem.mockReset();
  state.createItem.mockResolvedValue({ id: 'itemNEWNEWNEWNEWNEW1', created: true });
});

describe('required marking (D-119)', () => {
  it('a red asterisk on Name and the required custom field; "(optional)" nowhere on them', async () => {
    const { container } = renderView();
    const name = screen.getByLabelText('Name');
    const width = screen.getByLabelText('Width');
    for (const field of [name, width]) {
      expect(field.getAttribute('aria-required')).toBe('true');
      const row = container.querySelector(`label[for="${field.id}"]`)?.parentElement;
      const mark = row?.querySelector('[data-required-mark]');
      expect(mark?.textContent).toBe('*');
      expect(mark?.getAttribute('aria-hidden')).toBe('true');
      // Error red on white; tangerine on the dark item card, where Name sits (D-130).
      expect(mark?.className).toContain(field === name ? 'text-attention' : 'text-danger');
      expect(row?.querySelector('.sr-only')?.textContent).toBe('required');
    }
    // The field's name stays its label: aria-required says "required" once.
    expect(screen.getByRole('textbox', { name: 'Name' })).toBe(name);
    for (const label of ['Order link', 'SKU', 'Description', 'Note']) {
      const field = screen.getByLabelText(label);
      expect(field.getAttribute('aria-required')).toBeNull();
    }
    expect(container.querySelectorAll('[data-required-mark]')).toHaveLength(2);
    for (const label of container.querySelectorAll('label')) {
      expect(label.textContent).not.toMatch(/^(Order link|SKU|Description|Note|Width) \(/);
    }
    await expectNoAxeViolations(container);
  });
});

describe('the asterisk is the only marker (D-119 follow-up)', () => {
  const mark = (field: HTMLElement) =>
    document.querySelector(`label[for="${field.id}"]`)?.parentElement;
  const expectMarked = (field: HTMLElement) => {
    expect(field.getAttribute('aria-required')).toBe('true');
    expect(mark(field)?.querySelector('[data-required-mark]')?.className).toContain('text-danger');
    expect(mark(field)?.querySelector('.sr-only')?.textContent).toBe('required');
  };

  it('no "(optional)" on any field; Starting quantity stays unmarked', () => {
    const { container } = renderView('manager');
    for (const label of container.querySelectorAll('label')) {
      expect(label.textContent).not.toContain('(optional)');
    }
    for (const label of ['Category', 'Supplier', 'Location', 'Minimum', 'Reorder up to']) {
      expect(screen.getByLabelText(label).getAttribute('aria-required')).toBeNull();
    }
    const start = screen.getByLabelText('Starting quantity');
    expect(start.getAttribute('aria-required')).toBeNull();
    expect(mark(start)?.querySelector('[data-required-mark]') ?? null).toBeNull();
    // Only Name and the required custom field carry the asterisk.
    expect(container.querySelectorAll('[data-required-mark]')).toHaveLength(2);
  });

  it('"Other…" unit: the unit name is marked required', async () => {
    const { container } = renderView();
    fireEvent.change(screen.getByLabelText('Unit'), { target: { value: '__other__' } });
    const dialog = within(screen.getByRole('dialog'));
    expectMarked(dialog.getByLabelText('Unit name'));
    expect(dialog.getByLabelText('Decimals').getAttribute('aria-required')).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('"New category…": the category name is marked required', async () => {
    const { container } = renderView();
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: '__new__' } });
    const dialog = within(screen.getByRole('dialog'));
    expectMarked(dialog.getByLabelText('Category name'));
    await expectNoAxeViolations(container);
  });
});

describe('removable fields on Add item (D-119)', () => {
  it('Order link, SKU, Description and an optional custom field have a 44 px ×; Name and a required field do not', () => {
    renderView();
    for (const label of ['Order link', 'SKU', 'Description', 'Note']) {
      const button = screen.getByRole('button', { name: `Remove ${label}` });
      expect(button.className).toMatch(/\bsize-11\b/);
    }
    expect(screen.queryByRole('button', { name: 'Remove Name' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove Width' })).toBeNull();
    expect(addFieldMenu()).toBeNull();
  });

  it('a removed field goes, focus moves to "Add field", and it is not sent', async () => {
    renderView();
    type('Name', 'Primer');
    type(/^Width/, '1');
    type('SKU', 'PR-1');
    type('Note', 'top shelf');
    remove('SKU');
    remove('Note');
    expect(screen.queryByLabelText('SKU')).toBeNull();
    expect(screen.queryByLabelText('Note')).toBeNull();
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(addFieldMenu());
    await save();
    const sent = state.createItem.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(sent).not.toHaveProperty('sku');
    expect(sent['custom']).toEqual({ [FIELD]: 1 });
  });

  it('"Add field" lists the removed ones and puts one back, focused and empty', async () => {
    const { container } = renderView();
    type('SKU', 'PR-1');
    remove('SKU');
    remove('Description');
    fireEvent.click(addFieldMenu() as HTMLElement);
    const menu = screen.getByRole('menu', { name: 'Add field' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((m) => m.textContent),
    ).toEqual(['SKU', 'Description']);
    await expectNoAxeViolations(container);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'SKU' }));
    await act(async () => {
      await Promise.resolve();
    });
    const sku = screen.getByLabelText<HTMLInputElement>('SKU');
    expect(sku.value).toBe('');
    expect(document.activeElement).toBe(sku);
    expect(JSON.parse(localStorage.getItem(KEY) ?? '[]')).toEqual(['description']);
  });

  it('remembered on this device for this person and company', () => {
    const first = renderView();
    remove('Order link');
    remove('Note');
    expect(new Set(JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[])).toEqual(
      new Set(['orderLink', `custom:${NOTE}`]),
    );
    first.unmount();
    renderView();
    expect(screen.queryByLabelText('Order link')).toBeNull();
    expect(screen.queryByLabelText('Note')).toBeNull();
    expect(screen.getByLabelText('SKU')).toBeTruthy();
  });

  it('a required field can never be removed, even if the device says so', () => {
    localStorage.setItem(KEY, JSON.stringify([`custom:${FIELD}`, 'name', 'sku']));
    renderView();
    expect(screen.getByLabelText('Width')).toBeTruthy();
    expect(screen.getByLabelText('Name')).toBeTruthy();
    expect(screen.queryByLabelText('SKU')).toBeNull();
  });

  it('storage blocked: every field shows, and a removal still holds on this form', () => {
    localStorage.setItem(KEY, JSON.stringify(['sku']));
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    try {
      renderView();
      expect(screen.getByLabelText('SKU')).toBeTruthy();
      remove('Description');
      expect(screen.queryByLabelText('Description')).toBeNull();
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });
});
