import type { GetEntitlementResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ID = 'itemAAAAAAAAAAAAAAA1';
const CAT = 'categoryAAAAAAAAAAA1';
const FIELD = 'finishAAAAAAAAAAAAA1';

const ts = (ms = 0) => ({ toMillis: () => ms, seconds: ms / 1000, nanoseconds: 0 });
const state = vi.hoisted(() => ({
  search: new URLSearchParams(),
  item: undefined as Record<string, unknown> | undefined,
  fields: [] as Array<{ id: string; data: Record<string, unknown> }>,
  fail: false,
  archive: vi.fn(),
  restore: vi.fn(),
  adjust: vi.fn(),
  /** Item document reads (getDoc). */
  reads: 0,
}));

vi.mock('next/navigation', () => ({ useSearchParams: () => state.search }));
vi.mock('../../../lib/firebase/client', () => ({ getDb: () => ({}) }));
vi.mock('firebase/firestore', () => ({
  Timestamp: { fromMillis: (ms: number) => ({ toMillis: () => ms }) },
  collection: () => ({}),
  doc: () => ({}),
  limit: () => ({}),
  query: () => ({}),
  getDoc: () =>
    (state.reads += 1) && state.fail
      ? Promise.reject(new Error('offline'))
      : Promise.resolve({ exists: () => state.item !== undefined, data: () => state.item }),
  getDocs: () =>
    Promise.resolve({ docs: state.fields.map((f) => ({ id: f.id, data: () => f.data })) }),
}));
vi.mock('../queries/reference-names', () => ({
  useReferenceNames: () => ({
    state: 'ready',
    names: { category: { [CAT]: { name: 'Ink', status: 'archived' } }, supplier: {}, location: {} },
  }),
}));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Harbor', timeZone: 'America/Toronto' }),
}));
// History has its own tests (item-history.test.tsx); here it shows what the page hands it.
vi.mock('./item-history', () => ({
  ItemHistory: (props: { isManager: boolean; added: Array<{ key: string }> }) => (
    <section aria-label="History (stub)">
      <span data-testid="history-manager">{String(props.isManager)}</span>
      <ul>
        {props.added.map((a) => (
          <li key={a.key}>{a.key}</li>
        ))}
      </ul>
    </section>
  ),
}));
vi.mock('../api/items-client', () => ({
  archiveItem: state.archive,
  restoreItem: state.restore,
  adjustStock: state.adjust,
}));

import { LIST_QUERY_KEY } from './items-view';
import { STOCK_MESSAGES } from '../stock-adjust';
import { DETAIL_MESSAGES, ItemDetailView } from './item-detail-view';

function itemDoc(extra: Record<string, unknown> = {}) {
  return {
    name: 'Black ink 700 ml',
    nameLower: 'black ink 700 ml',
    sku: 'INK-BK',
    skuLower: 'ink-bk',
    description: 'Line one\nLine two',
    categoryId: CAT,
    supplierId: null,
    locationId: null,
    custom: { [FIELD]: 'optGloss' },
    unit: 'each',
    precision: 0,
    quantity: 3,
    minQuantity: 4,
    reorderTarget: 12,
    lowStock: true,
    status: 'active',
    procurement: { state: 'none' },
    createdAt: ts(Date.UTC(2026, 9, 20)),
    createdBy: 'aliceUid01',
    createdByName: 'Alice Manager',
    updatedAt: ts(),
    updatedBy: 'aliceUid01',
    version: 2,
    ...extra,
  };
}
const entitlement = (accessMode: 'full' | 'read_only'): EntitlementState => ({
  state: 'ready',
  value: {
    accessMode,
    subscriptionStatus: 'trialing',
    trialEndsAt: Date.now(),
    showTrialBanner: false,
  } satisfies GetEntitlementResult,
});
async function renderView(role: 'manager' | 'employee' = 'manager', ent = entitlement('full')) {
  const result = render(
    <CompanyContext value={{ companyId: C, role }}>
      <EntitlementContext value={{ entitlement: ent, refresh: vi.fn() }}>
        <ItemDetailView />
      </EntitlementContext>
    </CompanyContext>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  return result;
}
const row = (label: string) => {
  const term = screen.getByText(label, { selector: 'dt' });
  return term.nextElementSibling?.textContent ?? '';
};

beforeEach(() => {
  state.search = new URLSearchParams({ company: C, item: ID });
  state.item = itemDoc();
  state.fields = [
    {
      id: FIELD,
      data: {
        label: 'Finish',
        type: 'select',
        options: [
          { id: 'optMatte', label: 'Matte', status: 'active' },
          { id: 'optGloss', label: 'Gloss', status: 'archived' },
        ],
        required: false,
        order: 0,
        status: 'active',
        createdAt: ts(),
        createdBy: 'aliceUid01',
        updatedAt: ts(),
        version: 1,
      },
    },
  ];
  state.fail = false;
  state.archive.mockReset();
  state.adjust.mockReset();
  state.reads = 0;
  state.restore.mockReset();
  sessionStorage.clear();
});

describe('what an item is', () => {
  it('an item without a category, supplier or location says so in words (D-083)', async () => {
    state.item = itemDoc({ categoryId: null });
    await renderView();
    expect(row('Category')).toBe('No category');
    expect(row('Supplier')).toBe('No supplier');
    expect(row('Location')).toBe('No location');
  });

  it('quantity, status, details and custom values; an archived option or category says so', async () => {
    const { container } = await renderView();
    expect(screen.getByRole('heading', { level: 1, name: 'Black ink 700 ml' })).toBeTruthy();
    const stock = screen.getByRole('region', { name: 'Stock' });
    expect(stock.textContent).toContain('3 each');
    expect(within(stock).getByText('Low stock')).toBeTruthy();
    expect(row('Category')).toBe('Ink (archived)');
    expect(row('Supplier')).toBe('No supplier');
    expect(row('Location')).toBe('No location');
    expect(row('Minimum')).toBe('4 each');
    expect(row('Reorder up to')).toBe('12 each');
    expect(row('Finish')).toBe('Gloss (archived)');
    expect(row('Added')).toContain('by Alice Manager');
    await expectNoAxeViolations(container);
  });

  it('managers see "No minimum set"; employees see "Not set"', async () => {
    state.item = itemDoc({ minQuantity: null, lowStock: false });
    const manager = await renderView('manager');
    expect(row('Minimum')).toBe(DETAIL_MESSAGES.noMinimum);
    manager.unmount();
    await renderView('employee');
    expect(row('Minimum')).toBe('Not set');
  });

  it('a missing or malformed item, or a bad ID, shows one message', async () => {
    state.item = undefined;
    const a = await renderView();
    expect(screen.getByText(DETAIL_MESSAGES.missing)).toBeTruthy();
    a.unmount();
    state.item = { name: 'broken' };
    const b = await renderView();
    expect(screen.getByText(DETAIL_MESSAGES.missing)).toBeTruthy();
    b.unmount();
    state.search = new URLSearchParams({ company: C, item: '../x' });
    await renderView();
    expect(screen.getByText(DETAIL_MESSAGES.missing)).toBeTruthy();
  });

  it('a read failure offers to try again', async () => {
    state.fail = true;
    await renderView();
    expect(screen.getByText(DETAIL_MESSAGES.loadFailed)).toBeTruthy();
    state.fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('heading', { level: 1, name: 'Black ink 700 ml' });
  });

  it('"All items" goes back to the list as it was', async () => {
    sessionStorage.setItem(LIST_QUERY_KEY, `company=${C}&q=ink&sort=quantity`);
    await renderView();
    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'All items' }).getAttribute('href')).toMatch(
        new RegExp(`^/c/items/?\\?q=ink&sort=quantity&company=${C}$`),
      );
    });
  });
});

describe('archive and restore (managers)', () => {
  it('employees and read-only companies see no actions', async () => {
    const employee = await renderView('employee');
    expect(screen.queryByRole('button', { name: /Archive|Restore/ })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull();
    employee.unmount();
    await renderView('manager', entitlement('read_only'));
    expect(screen.queryByRole('button', { name: /Archive|Restore/ })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull();
  });

  it('managers open the item for editing (D-080)', async () => {
    await renderView('manager');
    expect(screen.getByRole('link', { name: 'Edit' }).getAttribute('href')).toMatch(
      new RegExp(`^/c/items/edit/?\\?item=${ID}&company=${C}$`),
    );
  });

  it('archiving asks first, then reloads the item', async () => {
    state.archive.mockResolvedValue({ changed: true });
    await renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Its SKU stays reserved/)).toBeTruthy();
    state.item = itemDoc({ status: 'archived', version: 3 });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));
      await Promise.resolve();
    });
    expect(state.archive).toHaveBeenCalledWith(C, ID);
    await screen.findByText(DETAIL_MESSAGES.archived);
    expect(screen.getByRole('button', { name: 'Restore' })).toBeTruthy();
  });

  it.each([
    ['PLAN_LIMIT_EXCEEDED', "Your plan's item limit is reached. Archive another item first."],
    ['SKU_TAKEN', 'Another item now uses this SKU. Change that item’s SKU first.'],
  ])('a restore refused with %s says why', async (code, message) => {
    state.item = itemDoc({ status: 'archived' });
    state.restore.mockRejectedValue(new Error(`${code} [400]`));
    await renderView();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
      await Promise.resolve();
    });
    expect(screen.getByRole('alert').textContent).toBe(message);
  });
});

describe('stock (D-084)', () => {
  const stockButtons = () =>
    screen.queryAllByRole('button', { name: /^(Used|Add stock|Set counted quantity)$/ });
  const inStock = () => screen.getByRole('region', { name: 'Stock' });

  it('every member of a company with full access gets the three buttons', async () => {
    const employee = await renderView('employee');
    expect(stockButtons()).toHaveLength(3);
    await expectNoAxeViolations(employee.container);
    employee.unmount();
    await renderView('manager');
    expect(stockButtons()).toHaveLength(3);
  });

  it('archived items and read-only companies get the notice instead', async () => {
    state.item = itemDoc({ status: 'archived' });
    const archived = await renderView('employee');
    expect(stockButtons()).toEqual([]);
    expect(screen.getByText(DETAIL_MESSAGES.archived)).toBeTruthy();
    archived.unmount();
    state.item = itemDoc();
    const readOnly = await renderView('employee', entitlement('read_only'));
    expect(stockButtons()).toEqual([]);
    expect(screen.getByRole('alert').textContent).toBe(STOCK_MESSAGES.readOnly);
    await expectNoAxeViolations(readOnly.container);
  });

  it('a saved change updates the quantity and the status pill from the result, with no read', async () => {
    state.adjust.mockResolvedValue({
      movementId: `mv_${'A'.repeat(20)}`,
      applied: true,
      previousQuantity: 3,
      newQuantity: 8,
      delta: 5,
      quantity: 8,
      lowStock: false,
    });
    await renderView('employee');
    expect(inStock().textContent).toContain('3 each');
    expect(within(inStock()).getByText('Low stock')).toBeTruthy();
    const reads = state.reads;
    fireEvent.click(screen.getByRole('button', { name: 'Add stock' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: '5' } });
    await act(async () => {
      fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
      await Promise.resolve();
    });
    expect(inStock().textContent).toContain('8 each');
    // The pill: "Low stock" is gone, and "In stock" now appears twice (the caption and the pill).
    expect(within(inStock()).queryByText('Low stock')).toBeNull();
    expect(within(inStock()).getAllByText('In stock')).toHaveLength(2);
    expect(screen.getByText('Added 5 each. Now 8 each.')).toBeTruthy();
    expect(state.reads).toBe(reads);
    // History gets the new movement from the result, at the top, without a read.
    const history = screen.getByRole('region', { name: 'History (stub)' });
    expect(within(history).getByText(`movement:mv_${'A'.repeat(20)}`)).toBeTruthy();
  });

  it('"Count again" reads the item once, quietly, and the page follows', async () => {
    state.adjust.mockRejectedValueOnce(new Error('QUANTITY_CHANGED [409]'));
    await renderView('employee');
    fireEvent.click(screen.getByRole('button', { name: 'Set counted quantity' }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
      await Promise.resolve();
    });
    const reads = state.reads;
    state.item = itemDoc({ quantity: 1 });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Count again' }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(state.reads).toBe(reads + 1);
    expect(inStock().textContent).toContain('1 each');
    expect(screen.queryByText('Loading the item…')).toBeNull();
    expect(within(screen.getByRole('dialog')).getByText(/· 1 each in stock/)).toBeTruthy();
  });
});

describe('History (D-085)', () => {
  it('is at the bottom, told who is looking', async () => {
    const manager = await renderView('manager');
    expect(screen.getByTestId('history-manager').textContent).toBe('true');
    manager.unmount();
    await renderView('employee');
    expect(screen.getByTestId('history-manager').textContent).toBe('false');
  });
});
