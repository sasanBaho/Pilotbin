import type { GetEntitlementResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';

/** Add item opened from a row's Duplicate (D-098). */
const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SOURCE = 'itemSOURCESOURCESOU1';
const CAT = 'categoryAAAAAAAAAAA1';
const OLD = 'categoryOLDOLDOLDOLD1';
const SUP = 'supplierAAAAAAAAAAA1';
const FIELD = 'widthAAAAAAAAAAAAAA1';
const ts = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };

interface DuplicateState {
  search: URLSearchParams;
  source: Record<string, unknown>;
  withCost: boolean[];
  replace: ReturnType<typeof vi.fn>;
  createItem: ReturnType<typeof vi.fn>;
}
const state = vi.hoisted((): DuplicateState => ({
  search: new URLSearchParams(),
  source: { state: 'none' },
  /** Whether the view asked for the source's cost (managers only, D-136). */
  withCost: [] as boolean[],
  replace: vi.fn(),
  createItem: vi.fn(),
}));

// The company's switches, loaded at their defaults (D-135, D-138).
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({
    name: null,
    timeZone: null,
    switches: {
      addItems: true,
      editItems: false,
      setStockLevels: true,
      addCustomFields: true,
      receiveDeliveries: true,
      seeItemCosts: false,
    },
    currency: 'USD',
  }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: state.replace }),
  useSearchParams: () => state.search,
}));
// As the real hook: the cost is read only when asked for (a manager's copy).
vi.mock('../queries/use-duplicate-source', () => ({
  useDuplicateSource: (_company: string, _from: string | null, withCost: boolean) => {
    state.withCost.push(withCost);
    return state.source['state'] === 'ready' && !withCost
      ? { ...state.source, cost: { minor: null } }
      : state.source;
  },
}));
vi.mock('../queries/use-item-form-data', () => ({
  useItemFormData: () => ({
    data: {
      state: 'ready',
      units: [
        { label: 'each', precision: 0 },
        { label: 'litre', precision: 2 },
      ],
      fields: [
        {
          id: FIELD,
          field: {
            label: 'Width',
            type: 'number',
            required: false,
            order: 0,
            status: 'active',
            createdAt: ts,
            createdBy: 'aliceUid01',
            updatedAt: ts,
            version: 1,
          },
        },
      ],
    },
    reload: vi.fn(),
  }),
}));
vi.mock('../queries/reference-names', () => ({
  useReferenceNames: () => ({
    state: 'ready',
    names: {
      category: {
        [CAT]: { name: 'Ink', status: 'active' },
        [OLD]: { name: 'Old inks', status: 'archived' },
      },
      supplier: { [SUP]: { name: 'Grand & Toy', status: 'active' } },
      location: {},
    },
  }),
  rememberReferenceName: vi.fn(),
}));
vi.mock('../api/items-client', () => ({ createItem: state.createItem }));
vi.mock('../../catalog/api/catalog-client', () => ({ createReferenceEntry: vi.fn() }));

import { CREATE_MESSAGES, ItemCreateView } from './item-create-view';

const source = (extra: Record<string, unknown> = {}) => ({
  name: 'Black ink 700 ml',
  nameLower: 'black ink 700 ml',
  sku: 'INK-BK',
  skuLower: 'ink-bk',
  orderLink: 'https://www.amazon.ca/dp/B0123',
  categoryId: CAT,
  supplierId: SUP,
  locationId: null,
  photo: { url: 'https://x.example/p.jpg' },
  custom: { [FIELD]: 54 },
  unit: 'litre',
  precision: 1,
  quantity: 7,
  minQuantity: 2,
  reorderTarget: 10,
  lowStock: false,
  status: 'active',
  procurement: { state: 'none' },
  createdAt: ts,
  createdBy: 'aliceUid01',
  createdByName: 'Alice',
  updatedAt: ts,
  updatedBy: 'aliceUid01',
  version: 3,
  ...extra,
});
const ready = (
  extra: Record<string, unknown> = {},
  taken: string[] = [],
  cost: { minor: number | null } | 'unreadable' = { minor: null },
) => ({
  state: 'ready',
  item: source(extra),
  taken: new Set(taken),
  cost,
});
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
const renderView = async (role: 'manager' | 'employee' = 'manager') => {
  const view = render(
    <CompanyContext value={{ companyId: C, role }}>
      <EntitlementContext value={{ entitlement, refresh: vi.fn() }}>
        <ItemCreateView />
      </EntitlementContext>
    </CompanyContext>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  return view;
};
/** The notice above the form (the photo chooser has a status region of its own). */
const notice = () =>
  screen.getAllByRole('status').find((el) => el.textContent.startsWith('A copy of'));
const value = (label: string | RegExp) => screen.getByLabelText<HTMLInputElement>(label).value;
const save = async () => {
  await act(async () => {
    fireEvent.submit(screen.getByRole('button', { name: 'Add item' }));
    await Promise.resolve();
  });
};

beforeEach(() => {
  state.search = new URLSearchParams({ company: C, from: SOURCE });
  state.source = ready();
  state.withCost = [];
  state.replace.mockReset();
  state.createItem.mockReset();
});

describe('Duplicate (D-098)', () => {
  it('pre-fills a copy: "(copy)", no SKU, quantity 0, the rest kept; focus on the name', async () => {
    const { container } = await renderView();
    expect(value('Name')).toBe('Black ink 700 ml (copy)');
    expect(value('SKU')).toBe('');
    expect(value('Order link')).toBe('https://www.amazon.ca/dp/B0123');
    expect(value('Category')).toBe(CAT);
    expect(value('Supplier')).toBe(SUP);
    expect(value('Unit')).toBe('litre');
    // No Decimals on any item form (D-146): the copy takes its unit's precision.
    expect(screen.queryByLabelText('Decimals')).toBeNull();
    expect(value('Starting quantity')).toBe('0');
    expect(value(/^Minimum/)).toBe('2');
    // "Reorder up to" isn't offered or copied (D-136, D-137).
    expect(screen.queryByLabelText(/^Reorder up to/)).toBeNull();
    expect(value(/^Width/)).toBe('54');
    expect(screen.getByRole('button', { name: 'Choose a photo' })).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText('Name'));
    });
    expect(notice()?.textContent).toBe(
      `A copy of “Black ink 700 ml”, with no SKU, no photo and a starting quantity of 0. ${CREATE_MESSAGES.copyNothingSaved}`,
    );
    // Nothing is saved until Add item.
    expect(state.createItem).not.toHaveBeenCalled();
    await expectNoAxeViolations(container);
  });

  it('the next free copy name when "(copy)" is taken', async () => {
    state.source = ready({}, ['black ink 700 ml (copy)', 'black ink 700 ml (copy 2)']);
    await renderView();
    expect(value('Name')).toBe('Black ink 700 ml (copy 3)');
  });

  it('Add item creates the copy with a new request, through the normal create', async () => {
    state.createItem.mockResolvedValue({ id: 'itemNEWNEWNEWNEWNEW1', created: true });
    await renderView();
    await save();
    expect(state.createItem).toHaveBeenCalledWith(C, expect.any(String), {
      name: 'Black ink 700 ml (copy)',
      orderLink: 'https://www.amazon.ca/dp/B0123',
      categoryId: CAT,
      supplierId: SUP,
      locationId: null,
      unit: { label: 'litre' },
      // litre's precision, not the source's hand-set 1 (D-146).
      precision: 2,
      quantity: 0,
      minQuantity: 2,
      custom: { [FIELD]: 54 },
    });
    expect(state.replace).toHaveBeenCalledWith(
      `/c/items/item/?item=itemNEWNEWNEWNEWNEW1&company=${C}`,
    );
  });

  it('an archived category is left out, and the notice says so', async () => {
    state.source = ready({ categoryId: OLD });
    await renderView();
    expect(value('Category')).toBe('');
    expect(notice()?.textContent).toContain(
      'Not copied: the category “Old inks”, which is archived.',
    );
  });

  it("an employee's copy keeps the stock levels (D-131) and sends them", async () => {
    state.createItem.mockResolvedValue({ id: 'itemNEWNEWNEWNEWNEW1', created: true });
    await renderView('employee');
    expect(value(/^Minimum/)).toBe('2');
    expect(notice()?.textContent ?? '').not.toContain('the minimum');
    await save();
    expect(state.createItem).toHaveBeenCalledWith(
      C,
      expect.any(String),
      expect.objectContaining({ minQuantity: 2 }),
    );
  });

  it('an edit is never overwritten by the copy', async () => {
    await renderView();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Black ink, 1 L' } });
    await act(async () => {
      await Promise.resolve();
    });
    expect(value('Name')).toBe('Black ink, 1 L');
  });

  it.each([
    ['archived', CREATE_MESSAGES.copyArchived],
    ['missing', CREATE_MESSAGES.copyMissing],
  ] as const)('a %s source: an empty form and a notice', async (kind, message) => {
    state.source = { state: kind };
    await renderView();
    expect(screen.getByText(message).getAttribute('role')).toBe('status');
    expect(notice()).toBeUndefined();
    expect(value('Name')).toBe('');
  });

  it('while the source loads, the form waits', async () => {
    state.source = { state: 'loading' };
    await renderView();
    expect(screen.getByRole('status').textContent).toBe('Loading the form…');
    expect(screen.queryByLabelText('Name')).toBeNull();
  });

  it('without from=, Add item is the plain empty form', async () => {
    state.search = new URLSearchParams({ company: C });
    state.source = { state: 'none' };
    await renderView();
    expect(value('Name')).toBe('');
    expect(notice()).toBeUndefined();
    expect(screen.queryByText(CREATE_MESSAGES.copyMissing)).toBeNull();
  });
});

describe("Duplicate and the unit cost (D-136, owner's addition)", () => {
  it("a manager's copy carries the cost into the form, and Add item sends it", async () => {
    state.source = ready({}, [], { minor: 1250 });
    state.createItem.mockResolvedValue({ id: 'itemNEWNEWNEWNEWNEW1', created: true });
    await renderView('manager');
    expect(state.withCost.every(Boolean)).toBe(true);
    expect(value('Unit cost')).toBe('12.50');
    await save();
    expect(state.createItem).toHaveBeenCalledWith(
      C,
      expect.any(String),
      expect.objectContaining({ unitCost: 1250 }),
    );
  });

  it("an employee's copy never reads a cost, shows no field and sends none", async () => {
    state.source = ready({}, [], { minor: 1250 });
    state.createItem.mockResolvedValue({ id: 'itemNEWNEWNEWNEWNEW1', created: true });
    await renderView('employee');
    expect(state.withCost.some(Boolean)).toBe(false);
    expect(screen.queryByLabelText('Unit cost')).toBeNull();
    await save();
    expect(state.createItem.mock.calls[0]?.[2]).not.toHaveProperty('unitCost');
    expect(notice()?.textContent).not.toContain('cost');
  });

  it("a manager's copy whose cost couldn't be read says so, and sends none", async () => {
    state.source = ready({}, [], 'unreadable');
    state.createItem.mockResolvedValue({ id: 'itemNEWNEWNEWNEWNEW1', created: true });
    await renderView('manager');
    expect(value('Unit cost')).toBe('');
    expect(notice()?.textContent).toContain("Not copied: the unit cost, which couldn't be read.");
    await save();
    expect(state.createItem.mock.calls[0]?.[2]).not.toHaveProperty('unitCost');
  });
});
