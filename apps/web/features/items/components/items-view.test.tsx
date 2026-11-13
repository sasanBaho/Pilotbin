import type { GetEntitlementResult, ItemDoc } from '@pilotbin/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';
import type { ListedItem } from '../queries/item-pages';
import type { ItemListState } from '../queries/use-item-list';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const CAT = 'categoryAAAAAAAAAAA1';

const state = vi.hoisted(() => {
  const names: Record<string, Record<string, { name: string; status: string }>> = {
    category: { categoryAAAAAAAAAAA1: { name: 'Ink', status: 'active' } },
    supplier: {},
    location: {},
  };
  return {
    search: new URLSearchParams(),
    replace: vi.fn(),
    list: { status: 'loading' },
    loadMore: vi.fn(),
    retry: vi.fn(),
    requests: [] as unknown[],
    names,
    archive: vi.fn<(companyId: string, id: string) => Promise<unknown>>(),
    /** The live company switches (D-135); undefined is the defaults. */
    switches: undefined as Record<string, boolean> | undefined,
  };
});
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: null, timeZone: null, switches: state.switches }),
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => state.search,
  useRouter: () => ({ replace: state.replace }),
  usePathname: () => '/c/items/',
}));
vi.mock('../queries/use-item-list', () => ({
  useItemList: (_c: string, request: unknown) => {
    state.requests.push(request);
    return { state: state.list, loadMore: state.loadMore, retry: state.retry };
  },
}));
// Archive item archives through the existing action (D-119, named in D-154); nothing else.
vi.mock('../api/items-client', () => ({ archiveItem: state.archive }));
vi.mock('../queries/reference-names', () => ({
  useReferenceNames: () => ({ state: 'ready', names: state.names }),
}));
// The banner has its own tests (it reads Firestore); here only that it is on the page.
vi.mock('../../confirm/components/confirm-banner', () => ({
  ConfirmBanner: () => <p data-testid="confirm-banner">The banner</p>,
}));
// The sheet has its own tests; here only what the row asks it for, and what it hands back.
vi.mock('../../confirm/components/ask-confirm-sheet', () => ({
  AskConfirmSheet: ({
    target,
    onDone,
  }: {
    target: { kind: string; id: string; name: string } | null;
    onDone: (text: string, tone: 'success' | 'info') => void;
  }) =>
    target === null ? null : (
      <div role="dialog" aria-label={`Sheet ${target.kind} ${target.id} ${target.name}`}>
        <button
          type="button"
          onClick={() => {
            onDone('Stock count request sent to 2 people for 1 item.', 'success');
          }}
        >
          Done
        </button>
      </div>
    ),
}));

import { OUT_SEARCH_NOTE, OUT_SORT_NOTE, SEARCH_SORT_NOTE } from './item-filters';
import { SEARCH_DELAY_MS } from './item-search';
import { ARCHIVE_ITEM_MESSAGES } from './item-row';
import { ITEMS_MESSAGES, ItemsView } from './items-view';

const ts = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };
function listed(n: number, item: Partial<ItemDoc> = {}): ListedItem {
  return {
    id: `item${String(n).padStart(16, '0')}`,
    item: {
      name: `Item ${String(n)}`,
      nameLower: `item ${String(n)}`,
      sku: `SKU-${String(n)}`,
      skuLower: `sku-${String(n)}`,
      categoryId: CAT,
      supplierId: null,
      locationId: null,
      custom: {},
      unit: 'each',
      precision: 0,
      quantity: 9,
      minQuantity: 2,
      lowStock: false,
      status: 'active',
      procurement: { state: 'none' },
      createdAt: ts,
      createdBy: 'aliceUid01',
      createdByName: 'Alice',
      updatedAt: ts,
      updatedBy: 'aliceUid01',
      version: 1,
      ...item,
    },
  };
}
const ready = (
  items: ListedItem[],
  extra: Partial<Extract<ItemListState, { status: 'ready' }>> = {},
): ItemListState => ({
  status: 'ready',
  items,
  more: false,
  capped: false,
  loadingMore: false,
  moreFailed: false,
  ...extra,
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

function tree(role: 'manager' | 'employee', ent: EntitlementState) {
  return (
    <CompanyContext value={{ companyId: C, role }}>
      <EntitlementContext value={{ entitlement: ent, refresh: vi.fn() }}>
        <ItemsView />
      </EntitlementContext>
    </CompanyContext>
  );
}
const renderView = (role: 'manager' | 'employee' = 'manager', ent = entitlement('full')) => {
  const result = render(tree(role, ent));
  return {
    ...result,
    again: () => {
      result.rerender(tree(role, ent));
    },
  };
};
const lastUrl = () => String(state.replace.mock.calls.at(-1)?.[0]);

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
  state.search = new URLSearchParams({ company: C });
  state.names = {
    category: { [CAT]: { name: 'Ink', status: 'active' } },
    supplier: {},
    location: {},
  };
  state.replace.mockReset();
  state.loadMore.mockReset();
  state.retry.mockReset();
  state.requests = [];
  state.list = ready([
    listed(1, { quantity: 0, lowStock: true }),
    listed(2, { quantity: 3, lowStock: true, minQuantity: 4 }),
    listed(3, { minQuantity: null, categoryId: null, sku: undefined, skuLower: undefined }),
  ]);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the line under the name (D-146)', () => {
  it('a SKU shows; without one, the category alone (phones) and no "No SKU"', () => {
    state.list = ready([
      listed(1),
      listed(2, { sku: undefined, skuLower: undefined }),
      listed(3, { categoryId: null, sku: undefined, skuLower: undefined }),
    ]);
    renderView();
    const rows = within(screen.getByRole('list', { name: 'Items' })).getAllByRole('link');
    const meta = rows.map((row) => row.querySelector('[data-item-meta]'));
    expect(meta[0]?.textContent).toBe('Ink · SKU-1');
    // The category on phones only (desktop has its own column), and no separator after it.
    expect(meta[1]?.textContent).toBe('Ink');
    expect(meta[1]?.className).toContain('lg:hidden');
    expect(meta[0]?.className).not.toContain('lg:hidden');
    // Neither a category nor a SKU: no line at all.
    expect(meta[2]).toBeNull();
    for (const row of rows) expect(row.textContent).not.toContain('No SKU');
  });
});

describe('the list', () => {
  it('rows: name, SKU, category, quantity and a status with a text label', async () => {
    const { container } = renderView();
    const rows = within(screen.getByRole('list', { name: 'Items' })).getAllByRole('link');
    expect(rows).toHaveLength(3);
    expect(rows[0]?.textContent).toContain('Item 1');
    expect(rows[0]?.textContent).toContain('SKU-1');
    expect(rows[0]?.textContent).toContain('Ink');
    expect(rows[0]?.textContent).toContain('Out of stock');
    expect(rows[1]?.textContent).toContain('Low stock');
    expect(rows[2]?.textContent).toContain('In stock');
    // No "No SKU" placeholder (D-146): the line under the name goes when there's nothing for it.
    expect(rows[2]?.textContent).not.toContain('SKU');
    expect(rows[2]?.querySelector('[data-item-meta]')).toBeNull();
    // next/link drops the trailing slash outside a build; the export adds it (trailingSlash).
    expect(rows[0]?.getAttribute('href')).toMatch(
      new RegExp(`^/c/items/item/?\\?item=${listed(1).id}&company=${C}$`),
    );
    expect(screen.getByRole('status').textContent).toBe('3 items shown');
    await expectNoAxeViolations(container);
  });

  it('managers see "No minimum" on active items without one; employees never', () => {
    const manager = renderView('manager');
    const rows = within(screen.getByRole('list', { name: 'Items' })).getAllByRole('link');
    expect(rows.map((r) => r.textContent.includes('No minimum'))).toEqual([false, false, true]);
    manager.unmount();
    renderView('employee');
    expect(screen.queryByText('No minimum')).toBeNull();
  });

  it('Import is in the header for managers only, read-only included (D-159)', () => {
    const manager = renderView('manager', entitlement('read_only'));
    const link = screen.getByRole('link', { name: 'Import' });
    expect(link.getAttribute('href')).toMatch(new RegExp(`^/c/items/import/?\\?company=${C}$`));
    manager.unmount();
    renderView('employee');
    expect(screen.queryByRole('link', { name: 'Import' })).toBeNull();
  });

  it('Print labels is in the header for managers only, read-only included (D-179)', () => {
    const manager = renderView('manager', entitlement('read_only'));
    const link = screen.getByRole('link', { name: 'Print labels' });
    expect(link.getAttribute('href')).toMatch(new RegExp(`^/c/items/labels/?\\?company=${C}$`));
    manager.unmount();
    renderView('employee');
    expect(screen.queryByRole('link', { name: 'Print labels' })).toBeNull();
  });

  it('Export is in the header for managers only, read-only included (D-173)', () => {
    const manager = renderView('manager', entitlement('read_only'));
    expect(screen.getByRole('button', { name: 'Export' }).getAttribute('aria-haspopup')).toBe(
      'dialog',
    );
    manager.unmount();
    renderView('employee');
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
  });

  it('Archived is a filter for managers only', () => {
    const manager = renderView('manager');
    expect(screen.getByRole('button', { name: 'Archived' })).toBeTruthy();
    manager.unmount();
    renderView('employee');
    expect(screen.queryByRole('button', { name: 'Archived' })).toBeNull();
    // An address asking for archived items gives an employee the active list.
    state.search = new URLSearchParams({ company: C, show: 'archived' });
    renderView('employee');
    expect(state.requests.at(-1)).toMatchObject({ status: 'active' });
  });
});

describe('duplicate from a row (D-098)', () => {
  const moreFor = (name: string) =>
    screen.queryByRole('button', { name: `More actions for ${name}` });

  it('every member gets a "⋯" button on each active row, outside the row link', async () => {
    const { container } = renderView('employee');
    const list = screen.getByRole('list', { name: 'Items' });
    expect(within(list).getAllByRole('button', { name: /^More actions for / })).toHaveLength(3);
    const more = moreFor('Item 1');
    // The row stays one link to the item; the button is a sibling, not inside it.
    expect(more?.closest('a')).toBeNull();
    expect(within(list).getAllByRole('link')).toHaveLength(3);
    fireEvent.click(more as HTMLElement);
    await act(async () => {
      await Promise.resolve();
    });
    const duplicate = screen.getByRole('menuitem', { name: 'Duplicate' });
    expect(duplicate.getAttribute('href')).toMatch(
      new RegExp(`^/c/items/new/?\\?from=${listed(1).id}&company=${C}$`),
    );
    // The menu opens on its first item: Report low stock (D-126), every member.
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Report low stock' }));
    await expectNoAxeViolations(container);
  });

  it('employees: Report low stock and Duplicate; when changes are off, Report low stock off with why', async () => {
    renderView('employee');
    fireEvent.click(moreFor('Item 1') as HTMLElement);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual([
      'Report low stock',
      'Duplicate',
    ]);
    cleanup();
    renderView('employee', entitlement('read_only'));
    fireEvent.click(moreFor('Item 1') as HTMLElement);
    await act(async () => {
      await Promise.resolve();
    });
    const [only, ...rest] = screen.getAllByRole('menuitem');
    expect(rest).toEqual([]);
    expect(only?.textContent).toBe(
      'Report low stockYour trial has ended, so restocking is turned off.',
    );
    expect(only?.getAttribute('aria-disabled')).toBe('true');
  });
});

describe('the "items to confirm" banner (D-111)', () => {
  it('is on Items for every member', () => {
    const employee = renderView('employee');
    expect(screen.getByTestId('confirm-banner')).toBeTruthy();
    employee.unmount();
    renderView('manager');
    expect(screen.getByTestId('confirm-banner')).toBeTruthy();
  });
});

describe('Stock count request from a row (D-111)', () => {
  const moreFor = (name: string) =>
    screen.getByRole('button', { name: `More actions for ${name}` });
  const open = async (name: string) => {
    fireEvent.click(moreFor(name));
    await act(async () => {
      await Promise.resolve();
    });
    return screen.getAllByRole('menuitem');
  };

  it('managers: Stock count request, then Duplicate; it opens the sheet for that item, focus back on "⋯" first', async () => {
    const { container } = renderView('manager');
    const items = await open('Item 1');
    expect(items.map((m) => m.textContent)).toEqual([
      'Stock count request',
      'Report low stock',
      'Duplicate',
      'Archive item',
    ]);
    await expectNoAxeViolations(container);
    fireEvent.click(items[0] as HTMLElement);
    expect(document.activeElement).toBe(moreFor('Item 1'));
    const sheet = screen.getByRole('dialog');
    expect(sheet.getAttribute('aria-label')).toBe(`Sheet item ${listed(1).id} Item 1`);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Stock count request sent to 2 people for 1 item.')).toBeTruthy();
  });

  it('an archived item: Stock count request off, with why; no Duplicate', async () => {
    state.list = ready([listed(2, { status: 'archived' })]);
    state.search = new URLSearchParams({ company: C, show: 'archived' });
    renderView('manager');
    const items = await open('Item 2');
    expect(items).toHaveLength(1);
    expect(items[0]?.getAttribute('aria-disabled')).toBe('true');
    expect(items[0]?.textContent).toBe(
      'Stock count requestThis item is archived, so nobody can be asked about it.',
    );
    fireEvent.click(items[0] as HTMLElement);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a read-only company: Stock count request off, with why; no Duplicate', async () => {
    renderView('manager', entitlement('read_only'));
    const items = await open('Item 1');
    expect(items.map((m) => m.textContent)).toEqual([
      'Stock count requestYour trial has ended, so requests are turned off.',
      'Report low stockYour trial has ended, so restocking is turned off.',
      `Archive item${ARCHIVE_ITEM_MESSAGES.readOnly}`,
    ]);
    expect(items[0]?.getAttribute('aria-disabled')).toBe('true');
    expect(items[1]?.getAttribute('aria-disabled')).toBe('true');
    // Archive item off, with why (D-119): choosing it does nothing.
    expect(items[2]?.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(items[2] as HTMLElement);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(state.archive).not.toHaveBeenCalled();
  });
});

describe('Archive item from a row (D-119, D-154)', () => {
  const moreFor = (name: string) =>
    screen.getByRole('button', { name: `More actions for ${name}` });
  const choose = async (name: string, label: string) => {
    fireEvent.click(moreFor(name));
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('menuitem', { name: label }));
  };

  beforeEach(() => {
    state.archive.mockReset();
  });

  it('employees never see it', async () => {
    renderView('employee');
    fireEvent.click(moreFor('Item 1'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual([
      'Report low stock',
      'Duplicate',
    ]);
  });

  it('asks first; Cancel leaves the item and returns focus to "⋯"', async () => {
    const { container } = renderView('manager');
    await choose('Item 1', 'Archive item');
    const dialog = screen.getByRole('dialog', { name: 'Archive “Item 1”?' });
    // Archiving hides it, keeps its history, and can be undone (D-154): never "delete".
    expect(within(dialog).getByText(ARCHIVE_ITEM_MESSAGES.body(false))).toBeTruthy();
    expect(ARCHIVE_ITEM_MESSAGES.body(false)).toBe(
      'Archiving hides the item from your lists and keeps all its history. Its SKU stays reserved. A manager can restore it from Archived.',
    );
    expect(dialog.textContent).not.toMatch(/delet/i);
    await expectNoAxeViolations(container);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(moreFor('Item 1'));
    expect(state.archive).not.toHaveBeenCalled();
  });

  it('confirmed: archives it (never a hard delete), says so, reads the list again', async () => {
    state.archive.mockResolvedValue({ status: 'archived' });
    renderView('manager');
    const reads = state.retry.mock.calls.length;
    await choose('Item 1', 'Archive item');
    const dialog = screen.getByRole('dialog', { name: 'Archive “Item 1”?' });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Archive item' }));
      await Promise.resolve();
    });
    expect(state.archive).toHaveBeenCalledExactlyOnceWith(C, listed(1).id);
    const notice = await screen.findByText(ARCHIVE_ITEM_MESSAGES.done('Item 1'));
    expect(ARCHIVE_ITEM_MESSAGES.done('Item 1')).toBe(
      'Archived “Item 1”. Its history is kept, and a manager can restore it from Archived.',
    );
    expect(state.retry.mock.calls.length).toBe(reads + 1);
    // The row is gone: focus goes to the result.
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(notice.closest('[tabindex="-1"]'));
  });

  it('refused: the reason, and the list as it was', async () => {
    state.archive.mockRejectedValue(new Error('ENTITLEMENT_READ_ONLY [403]'));
    renderView('manager');
    const reads = state.retry.mock.calls.length;
    await choose('Item 1', 'Archive item');
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Archive item' }),
      );
      await Promise.resolve();
    });
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(state.retry.mock.calls.length).toBe(reads);
  });
});

describe('search and sort (D-076, D-079)', () => {
  it('a search goes into the address once typing pauses', () => {
    vi.useFakeTimers();
    renderView();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search items by name or SKU' }), {
      target: { value: 'ink' },
    });
    expect(state.replace).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(SEARCH_DELAY_MS);
    });
    expect(lastUrl()).toBe(`/c/items/?q=ink&company=${C}`);
  });

  it('while searching, the sort is off and the page says why', () => {
    state.search = new URLSearchParams({ company: C, q: 'ink', sort: 'quantity' });
    renderView();
    // The sort is off, showing the order the results are in, and its note describes it.
    const sort = screen.getByLabelText<HTMLSelectElement>('Sort by');
    expect(sort.disabled).toBe(true);
    expect(sort.value).toBe('name');
    expect(screen.getByText(SEARCH_SORT_NOTE).id).toBe(sort.getAttribute('aria-describedby'));
    expect(state.requests.at(-1)).toMatchObject({ search: 'ink' });
  });

  it('out of stock (D-116): one tap for any member; lowest first, the sort off, with a note', () => {
    renderView('employee');
    fireEvent.click(screen.getByRole('button', { name: 'Out of stock' }));
    expect(lastUrl()).toBe(`/c/items/?show=out&company=${C}`);
    cleanup();
    state.search = new URLSearchParams({ company: C, show: 'out' });
    renderView('employee');
    expect(screen.getByRole('button', { name: 'Out of stock' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    const sort = screen.getByLabelText<HTMLSelectElement>('Sort by');
    expect(sort.disabled).toBe(true);
    expect(sort.value).toBe('quantity');
    expect(screen.getByText(OUT_SORT_NOTE)).toBeTruthy();
    expect(state.requests.at(-1)).toMatchObject({ outOfStockOnly: true, lowStockOnly: false });
  });

  it('out of stock is off while searching, and the page says so', () => {
    state.search = new URLSearchParams({ company: C, show: 'out', q: 'ink' });
    renderView();
    expect(screen.getByRole('button', { name: 'Out of stock' }).matches(':disabled')).toBe(true);
    expect(screen.getByText(`${SEARCH_SORT_NOTE} ${OUT_SEARCH_NOTE}`)).toBeTruthy();
    expect(state.requests.at(-1)).toMatchObject({ search: 'ink', outOfStockOnly: false });
  });

  it('the sort is one choice: lowest stock first (D-132)', () => {
    renderView();
    const sort = screen.getByLabelText<HTMLSelectElement>('Sort by');
    expect(sort.value).toBe('name');
    fireEvent.change(sort, { target: { value: 'quantity' } });
    expect(lastUrl()).toBe(`/c/items/?sort=quantity&company=${C}`);
  });

  it('low stock and one filter by category, supplier or location', () => {
    renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Low stock' }));
    expect(lastUrl()).toBe(`/c/items/?show=low&company=${C}`);
    fireEvent.change(screen.getByLabelText('Filter by'), {
      target: { value: `categoryId:${CAT}` },
    });
    expect(lastUrl()).toBe(`/c/items/?facet=categoryId%3A${CAT}&company=${C}`);
  });
});

describe('phones (D-184): the header icons and the Filters sheet', () => {
  const gear = () => screen.getByRole('button', { name: 'Item tools' });
  const toolNames = () => {
    fireEvent.click(gear());
    return within(screen.getByRole('menu', { name: 'Item tools' }))
      .getAllByRole('menuitem')
      .map((item) => item.textContent);
  };

  it('beside the title: Scan and the gear, icon-only with names; the buttons row is for 1024 px and up', () => {
    const { container } = renderView('manager');
    const scan = screen.getAllByRole('link', { name: 'Scan' });
    // The phone's icon link (named by aria-label) and the desktop button.
    expect(scan).toHaveLength(2);
    for (const link of scan) {
      expect(link.getAttribute('href')).toMatch(new RegExp(`^/c/scan/?\\?company=${C}$`));
    }
    expect(scan[0]?.textContent).toBe('');
    expect(scan[0]?.closest('.lg\\:hidden')).not.toBeNull();
    expect(gear().closest('.lg\\:hidden')).not.toBeNull();
    expect(gear().getAttribute('aria-haspopup')).toBe('menu');
    expect(screen.getByRole('link', { name: 'Restock' }).closest('.lg\\:contents')).not.toBeNull();
    expect(container.querySelector('.hidden.lg\\:contents')).not.toBeNull();
  });

  it('the gear menu: a manager’s four tools, read-only included; an employee’s Restock only', () => {
    const manager = renderView('manager', entitlement('read_only'));
    expect(toolNames()).toEqual(['Restock', 'Import', 'Export', 'Print labels']);
    const menu = screen.getByRole('menu', { name: 'Item tools' });
    expect(within(menu).getByRole('menuitem', { name: 'Restock' }).getAttribute('href')).toMatch(
      new RegExp(`^/c/items/restock/?\\?company=${C}$`),
    );
    expect(
      within(menu).getByRole('menuitem', { name: 'Print labels' }).getAttribute('href'),
    ).toMatch(new RegExp(`^/c/items/labels/?\\?company=${C}$`));
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Export' }));
    expect(screen.getByRole('dialog', { name: 'Export to Excel' })).toBeTruthy();
    manager.unmount();
    renderView('employee');
    expect(toolNames()).toEqual(['Restock']);
  });

  it('no filters: "Filters", no badge, Clear all off', () => {
    renderView();
    const button = screen.getByRole('button', { name: 'Filters' });
    expect(button.querySelector('[data-filter-badge]')).toBeNull();
    expect(button.closest('.lg\\:hidden') ?? button).toBeTruthy();
    expect(button.className).toContain('lg:hidden');
    fireEvent.click(button);
    const sheet = screen.getByRole('dialog', { name: 'Filters' });
    expect(within(sheet).getByRole('button', { name: 'Clear all' })).toHaveProperty(
      'disabled',
      true,
    );
  });

  it('the badge counts Show, Filter by and the sort; Clear all resets all three', () => {
    state.search = new URLSearchParams({
      company: C,
      show: 'low',
      facet: `categoryId:${CAT}`,
      sort: 'quantity',
    });
    renderView();
    const button = screen.getByRole('button', { name: 'Filters, 3 active' });
    expect(button.querySelector('[data-filter-badge]')?.textContent).toBe('3');
    expect(button.querySelector('[data-filter-badge]')?.getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(button);
    const sheet = screen.getByRole('dialog', { name: 'Filters' });
    // The same controls as the desktop toolbar, and the same addresses.
    expect(within(sheet).getByRole('group', { name: 'Show' })).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Out of stock' }));
    expect(lastUrl()).toBe(
      `/c/items/?show=out&facet=categoryId%3A${CAT}&sort=quantity&company=${C}`,
    );
    fireEvent.click(within(sheet).getByRole('button', { name: 'Clear all' }));
    expect(lastUrl()).toBe(`/c/items/?company=${C}`);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog', { name: 'Filters' })).toBeNull();
  });

  it('a search is not counted and Clear all keeps it; the sort off while searching is not counted', () => {
    state.search = new URLSearchParams({ company: C, q: 'ink', show: 'low', sort: 'quantity' });
    renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Filters, 1 active' }));
    const sheet = screen.getByRole('dialog', { name: 'Filters' });
    expect(within(sheet).getByText(/^Search results are in name order/)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Clear all' }));
    expect(lastUrl()).toBe(`/c/items/?q=ink&company=${C}`);
  });
});

describe('Filter by follows the names copy (D-082)', () => {
  const OLD = 'categoryOLDAAAAAAAA1';
  const options = () =>
    Array.from(screen.getByLabelText<HTMLSelectElement>('Filter by').options).map(
      (o) => o.textContent,
    );

  it('lists active entries only; an archived one only while it is the current choice', () => {
    state.names = {
      category: {
        [CAT]: { name: 'Ink', status: 'active' },
        [OLD]: { name: 'Old ink', status: 'archived' },
      },
      supplier: { supplierAAAAAAAAAAA1: { name: 'Acme', status: 'active' } },
      location: {},
    };
    const first = renderView();
    expect(options()).toEqual(['Any category, supplier or location', 'Ink', 'Acme']);
    first.unmount();
    state.search = new URLSearchParams({ company: C, facet: `categoryId:${OLD}` });
    renderView();
    expect(options()).toEqual([
      'Any category, supplier or location',
      'Ink',
      'Old ink (archived)',
      'Acme',
    ]);
  });
});

describe('load more (D-079)', () => {
  it('announces the new count and moves focus to the first new item', () => {
    const first = Array.from({ length: 25 }, (_, n) => listed(n + 1));
    state.list = ready(first, { more: true });
    const view = renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(state.loadMore).toHaveBeenCalled();
    state.list = ready([...first, ...Array.from({ length: 25 }, (_, n) => listed(n + 26))], {
      more: true,
    });
    view.again();
    expect(screen.getByRole('status').textContent).toBe('50 items shown');
    // The link of the first new item, not just any element whose text includes it.
    expect(document.activeElement?.tagName).toBe('A');
    expect(document.activeElement?.getAttribute('href')).toContain(`item=${listed(26).id}&`);
  });

  it('at the screen cap, says how to narrow the list', () => {
    state.list = ready([listed(1)], { capped: true });
    renderView();
    expect(screen.getByText(ITEMS_MESSAGES.capped)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });
});

describe('states', () => {
  it('loading, error with retry, empty, and no match with a way out', () => {
    state.list = { status: 'loading' };
    const loading = renderView();
    expect(screen.getByRole('status').textContent).toBe('Loading items…');
    loading.unmount();

    state.list = { status: 'error' };
    const error = renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(state.retry).toHaveBeenCalled();
    error.unmount();

    state.list = ready([]);
    const empty = renderView();
    expect(screen.getByRole('status').textContent).toBe(ITEMS_MESSAGES.empty);
    empty.unmount();

    state.search = new URLSearchParams({ company: C, q: 'zzz', sort: 'quantity' });
    renderView();
    expect(screen.getByRole('status').textContent).toBe(ITEMS_MESSAGES.noMatch);
    fireEvent.click(screen.getByRole('button', { name: 'Clear search and filters' }));
    // Clearing keeps the chosen sort.
    expect(lastUrl()).toBe(`/c/items/?sort=quantity&company=${C}`);
  });

  it('add item for every member; off with why when changes are off (D-119)', async () => {
    const employee = renderView('employee');
    expect(screen.getAllByRole('link', { name: 'Add item' })).toHaveLength(2);
    employee.unmount();
    const { container } = renderView('manager', entitlement('read_only'));
    expect(screen.queryByRole('link', { name: 'Add item' })).toBeNull();
    const off = screen.getByRole('button', { name: 'Add item' });
    expect(off.matches(':disabled')).toBe(true);
    expect(document.getElementById(off.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      ITEMS_MESSAGES.readOnly,
    );
    await expectNoAxeViolations(container);
  });
});

describe('"Add items" for employees (D-135)', () => {
  const OFF = {
    addItems: false,
    editItems: false,
    setStockLevels: true,
    addCustomFields: true,
    receiveDeliveries: true,
  };
  const addLinks = () => screen.queryAllByRole('link', { name: 'Add item' });
  const menuFor = async (name: string) => {
    fireEvent.click(screen.getByRole('button', { name: `More actions for ${name}` }));
    await act(async () => {
      await Promise.resolve();
    });
    return screen.getAllByRole('menuitem').map((m) => m.textContent);
  };

  it("off: no Add item (header and the phone's +) and no Duplicate for an employee", async () => {
    state.switches = OFF;
    renderView('employee');
    expect(addLinks()).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Add item' })).toBeNull();
    expect(await menuFor('Item 1')).toEqual(['Report low stock']);
  });

  it('off: a manager is never limited', async () => {
    state.switches = OFF;
    renderView('manager');
    expect(addLinks()).toHaveLength(2);
    expect(await menuFor('Item 1')).toContain('Duplicate');
  });

  it('on (the default): the employee has Add item and Duplicate', async () => {
    renderView('employee');
    expect(addLinks()).toHaveLength(2);
    expect(await menuFor('Item 1')).toContain('Duplicate');
  });

  it('live: turning it off hides Add item without a reload', () => {
    const view = renderView('employee');
    expect(addLinks()).toHaveLength(2);
    state.switches = OFF;
    view.again();
    expect(addLinks()).toEqual([]);
  });

  it('read-only wins: Add item is shown off with the reason, even with the switch off', () => {
    state.switches = OFF;
    renderView('employee', entitlement('read_only'));
    const button = screen.getByRole('button', { name: 'Add item' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it('an empty list tells the employee to ask a manager; never a manager, never with the switch on', () => {
    state.list = ready([]);
    state.switches = OFF;
    const employee = renderView('employee');
    expect(screen.getByText('Ask a manager to add items.')).toBeTruthy();
    employee.unmount();
    renderView('manager');
    expect(screen.queryByText('Ask a manager to add items.')).toBeNull();
    cleanup();
    state.switches = {
      addItems: true,
      editItems: false,
      setStockLevels: true,
      addCustomFields: true,
      receiveDeliveries: true,
    };
    renderView('employee');
    expect(screen.queryByText('Ask a manager to add items.')).toBeNull();
  });
});

describe('while the switches load (D-138)', () => {
  it('an employee sees no Add item, no Duplicate, and no "Ask a manager" yet; a manager sees all at once', async () => {
    state.switches = undefined;
    try {
      const employee = renderView('employee');
      expect(screen.queryAllByRole('link', { name: 'Add item' })).toEqual([]);
      fireEvent.click(screen.getByRole('button', { name: 'More actions for Item 1' }));
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByRole('menuitem', { name: 'Duplicate' })).toBeNull();
      employee.unmount();
      state.list = ready([]);
      const empty = renderView('employee');
      expect(screen.queryByText('Ask a manager to add items.')).toBeNull();
      empty.unmount();
      renderView('manager');
      expect(screen.getAllByRole('link', { name: 'Add item' })).toHaveLength(2);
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
