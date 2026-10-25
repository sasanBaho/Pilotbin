import type { GetEntitlementResult, ItemDoc } from '@pilotbin/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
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
  };
});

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
vi.mock('../queries/reference-names', () => ({
  useReferenceNames: () => ({ state: 'ready', names: state.names }),
}));

import { SEARCH_SORT_NOTE } from './item-filters';
import { SEARCH_DELAY_MS } from './item-search';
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
    expect(rows[2]?.textContent).toContain('No SKU');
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
    expect(document.activeElement).toBe(duplicate);
    await expectNoAxeViolations(container);
  });

  it('no button on archived rows, or when changes are off', () => {
    state.list = ready([listed(1), listed(2, { status: 'archived' })]);
    const manager = renderView('manager');
    expect(moreFor('Item 1')).toBeTruthy();
    expect(moreFor('Item 2')).toBeNull();
    manager.unmount();
    renderView('manager', entitlement('read_only'));
    expect(moreFor('Item 1')).toBeNull();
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
    const sort = within(screen.getByRole('group', { name: 'Sort by' }));
    for (const button of sort.getAllByRole('button'))
      expect(button.matches(':disabled')).toBe(true);
    expect(screen.getByText(SEARCH_SORT_NOTE)).toBeTruthy();
    expect(state.requests.at(-1)).toMatchObject({ search: 'ink' });
  });

  it('lowest stock first is one tap', () => {
    renderView();
    const button = screen.getByRole('button', { name: 'Lowest stock first' });
    expect(button.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(button);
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

  it('add item for every member; none when changes are off', async () => {
    const employee = renderView('employee');
    expect(screen.getAllByRole('link', { name: 'Add item' })).toHaveLength(2);
    employee.unmount();
    const { container } = renderView('manager', entitlement('read_only'));
    expect(screen.queryByRole('link', { name: 'Add item' })).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe(ITEMS_MESSAGES.readOnly);
    await expectNoAxeViolations(container);
  });
});
