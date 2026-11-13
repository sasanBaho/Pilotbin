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
vi.mock('../queries/use-item-usage', () => ({
  useItemUsage: () => ({
    usage: {
      state: 'ready',
      totals: {
        thisMonth: { used: 3, received: 5 },
        lastMonth: { used: 0, received: 0 },
        thisYear: { used: 12, received: 20 },
      },
    },
    reload: vi.fn(),
  }),
}));
/** The live company switches (D-135); undefined is the defaults. */
const header = vi.hoisted(() => ({
  switches: undefined as Record<string, boolean> | undefined,
  currency: undefined as string | undefined,
}));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({
    name: 'Harbor',
    timeZone: 'America/Toronto',
    switches: header.switches,
    currency: header.currency,
  }),
}));
/** The cost listener (D-136): what it would hand back, and whether the page turned it on. */
type CostState = { state: 'loading' } | { state: 'ready'; minor: number | null };
const costMock = vi.hoisted((): { value: CostState; enabled: boolean[] } => ({
  value: { state: 'ready', minor: null },
  enabled: [],
}));
vi.mock('../queries/use-item-cost', () => ({
  useItemCost: (_company: string, _item: string | null, enabled: boolean) => {
    costMock.enabled.push(enabled);
    return enabled ? costMock.value : { state: 'off' };
  },
}));
// History has its own tests (item-history.test.tsx); here it shows what the page hands it.
vi.mock('./item-history', () => ({
  ItemHistory: (props: {
    isManager: boolean;
    canCorrect?: boolean;
    added: Array<{ key: string }>;
    onCorrected?: (result: unknown, target: { id: string }, note: string) => void;
  }) => (
    <section aria-label="History (stub)">
      <span data-testid="history-manager">{String(props.isManager)}</span>
      <span data-testid="history-can-correct">{String(props.canCorrect)}</span>
      <button
        type="button"
        onClick={() =>
          props.onCorrected?.(
            {
              movementId: 'corr_mvAAAAAAAAAAAAAAAAAAAA',
              applied: true,
              previousQuantity: 3,
              newQuantity: 5,
              delta: 2,
              quantity: 5,
              lowStock: false,
            },
            { id: 'mvAAAAAAAAAAAAAAAAAAAA' },
            'Recounted',
          )
        }
      >
        Simulate a correction
      </button>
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
import { ARCHIVE_ITEM_MESSAGES } from './item-row';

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
    readOnlyReason: accessMode === 'read_only' ? ('trial' as const) : null,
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
/** Whether Details has a row for this field: an unset one is left out (D-119). */
const hasRow = (label: string) => screen.queryByText(label, { selector: 'dt' }) !== null;

beforeEach(() => {
  header.switches = {
    addItems: true,
    editItems: false,
    setStockLevels: true,
    addCustomFields: true,
    receiveDeliveries: true,
  };
  header.currency = undefined;
  costMock.value = { state: 'ready', minor: null };
  costMock.enabled = [];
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
  it('on a phone: Restock, then Details, History, and Usage last (D-139), in reading order too', async () => {
    await renderView();
    const sections = [
      ...document.querySelectorAll('main h2, main section[aria-label="History (stub)"]'),
    ].map((el) => (el.tagName === 'H2' ? el.textContent : 'History'));
    expect(sections).toEqual(['Restock', 'Details', 'History', 'Usage']);
  });

  it('an item without a category, supplier or location leaves those rows out (D-119)', async () => {
    state.item = itemDoc({ categoryId: null });
    await renderView();
    expect(hasRow('Category')).toBe(false);
    expect(hasRow('Supplier')).toBe(false);
    expect(hasRow('Location')).toBe(false);
    expect(screen.queryByText('Not set')).toBeNull();
  });

  it('quantity, status, details and custom values; an archived option or category says so', async () => {
    const { container } = await renderView();
    expect(screen.getByRole('heading', { level: 1, name: 'Black ink 700 ml' })).toBeTruthy();
    const stock = screen.getByRole('region', { name: 'Stock' });
    expect(stock.textContent).toContain('3 each');
    expect(within(stock).queryByText('Low stock')).toBeNull();
    expect(row('Category')).toBe('Ink (archived)');
    // Unset: no row at all (D-119).
    expect(hasRow('Supplier')).toBe(false);
    expect(hasRow('Location')).toBe(false);
    expect(hasRow('Order link')).toBe(false);
    expect(row('Minimum')).toBe('4 each');
    // A stored "Reorder up to" is never shown (D-136, D-137).
    expect(hasRow('Reorder up to')).toBe(false);
    expect(row('Finish')).toBe('Gloss (archived)');
    expect(row('Added')).toContain('by Alice Manager');
    await expectNoAxeViolations(container);
  });

  it('no minimum: no Minimum row, for managers and employees (D-119)', async () => {
    state.item = itemDoc({ minQuantity: null, lowStock: false });
    const manager = await renderView('manager');
    expect(hasRow('Minimum')).toBe(false);
    manager.unmount();
    await renderView('employee');
    expect(hasRow('Minimum')).toBe(false);
  });

  it('a stored "Reorder up to", 0 included, has no row for anyone (D-136, D-137)', async () => {
    state.item = itemDoc({ reorderTarget: 0 });
    const manager = await renderView('manager');
    expect(hasRow('Reorder up to')).toBe(false);
    manager.unmount();
    await renderView('employee');
    expect(hasRow('Reorder up to')).toBe(false);
  });

  it('custom fields: only with a value, on all items too (D-119, amending D-115\'s "—")', async () => {
    const text = (id: string, label: string, order: number, extra: Record<string, unknown>) => ({
      id,
      data: {
        label,
        type: 'text',
        required: false,
        order,
        status: 'active',
        createdAt: ts(),
        createdBy: 'aliceUid01',
        updatedAt: ts(),
        version: 1,
        ...extra,
      },
    });
    state.fields = [
      text('colourAAAAAAAAAAAAA1', 'Colour', 0, {}),
      text('voltageAAAAAAAAAAAA1', 'Voltage', 1, { appliesTo: 'some' }),
      text('wattsAAAAAAAAAAAAAA1', 'Watts', 2, { appliesTo: 'some' }),
      text('binAAAAAAAAAAAAAAAA1', 'Bin', 3, { appliesTo: 'all' }),
    ];
    state.item = itemDoc({ custom: { wattsAAAAAAAAAAAAAA1: '60', binAAAAAAAAAAAAAAAA1: 'B4' } });
    const { container } = await renderView('employee');
    expect(hasRow('Colour')).toBe(false);
    expect(screen.queryByText('—')).toBeNull();
    expect(screen.queryByText('Voltage', { selector: 'dt' })).toBeNull();
    expect(row('Watts')).toBe('60');
    expect(row('Bin')).toBe('B4');
    await expectNoAxeViolations(container);
  });

  it('Details is a table: each label and value share one row, with no Decimals row (D-099); custom fields after the description (D-115)', async () => {
    await renderView();
    const details = screen.getByRole('region', { name: 'Details' });
    const rows = [...details.querySelectorAll('dl > div')];
    // The fixture has no supplier, location or order link: those rows are left out (D-119).
    // The SKU leads (D-129: no longer under the name).
    expect(rows.map((r) => r.querySelector('dt')?.textContent)).toEqual([
      'SKU',
      'Category',
      'QR code',
      'Minimum',
      'Description',
      'Finish',
      'Added',
    ]);
    for (const r of rows) {
      expect(r.children).toHaveLength(2);
      expect(r.className).toContain('min-h-11');
      expect(r.className).toContain('grid-cols-');
    }
    expect(screen.queryByText('Decimals', { selector: 'dt' })).toBeNull();
    // Labels muted and smaller; values darker and heavier, wrapping inside their column.
    expect(rows[0]?.querySelector('dt')?.className).toContain('text-fg-muted');
    expect(rows[0]?.querySelector('dd')?.className).toContain('text-fg');
    expect(rows[0]?.querySelector('dd')?.className).toContain('[overflow-wrap:anywhere]');
  });

  it('the dark item card (D-129): the name and status beside the photo, no SKU; the stock with its minimum, a bar and Update', async () => {
    await renderView('employee');
    const heading = screen.getByRole('heading', { level: 1, name: 'Black ink 700 ml' });
    expect(heading.parentElement?.textContent).not.toContain('INK-BK');
    expect(heading.parentElement?.textContent).toContain('Low stock');
    expect(heading.closest('[data-item-card]')?.className).toContain('bg-hero');
    const region = screen.getByRole('region', { name: 'Stock' });
    expect(region.textContent).toContain('Quantity: 3 each · minimum 4');
    // The bar is decorative (the words say it): 3 of 4 is 75%.
    const bar = region.querySelector<HTMLElement>('[data-stock-bar] > span');
    expect(bar?.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(bar?.style.width).toBe('75%');
    const stock = within(screen.getByRole('region', { name: 'Stock' }));
    expect(stock.queryByText('Low stock')).toBeNull();
    expect(stock.getByRole('button', { name: 'Update' })).toBeTruthy();
  });

  it.each(['employee', 'manager'] as const)(
    'a low or out-of-stock item says so under its name, once, for %s (D-114)',
    async (role) => {
      const low = await renderView(role);
      const name = () => screen.getByRole('heading', { level: 1, name: 'Black ink 700 ml' });
      expect(within(name().parentElement as HTMLElement).getByText('Low stock')).toBeTruthy();
      expect(screen.getAllByText('Low stock')).toHaveLength(1);
      low.unmount();
      state.item = itemDoc({ quantity: 0 });
      await renderView(role);
      expect(within(name().parentElement as HTMLElement).getByText('Out of stock')).toBeTruthy();
      expect(screen.getAllByText('Out of stock')).toHaveLength(1);
    },
  );

  it('Update is the one tangerine action; Edit, Stock count request and "⋯" are outlined (managers, D-129)', async () => {
    await renderView('manager');
    const primary = [...document.querySelectorAll('main a, main button')].filter((el) =>
      el.className.includes('bg-attention'),
    );
    expect(primary.map((el) => el.textContent)).toEqual(['Update']);
    // "+ / −" before it (D-119): decorative, so the name stays "Update".
    const icon = primary[0]?.querySelector('svg[data-icon="plus-slash-minus"]');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    expect(icon?.querySelectorAll('path')).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Update' })).toBe(primary[0]);
    expect(screen.getByRole('link', { name: 'Edit' }).className).toContain('border-border-strong');
    expect(screen.getByRole('button', { name: 'Stock count request' }).className).toContain(
      'border-border-strong',
    );
    // Archive item is in "⋯", marked as the dangerous choice.
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Black ink 700 ml' }));
    expect(screen.getByRole('menuitem', { name: 'Archive item' })).toBeTruthy();
    // QR labels (D-179): the labels page with this item chosen.
    expect(screen.getByRole('menuitem', { name: 'Print label' }).getAttribute('href')).toMatch(
      new RegExp(`^/c/items/labels/?\\?item=${ID}&company=${C}$`),
    );
  });

  describe('the QR code in Details (D-179 follow-up)', () => {
    const qrImage = () =>
      screen.getByRole('img', {
        name: 'QR code for Black ink 700 ml. Scanning it opens this item in Pilotbin.',
      });
    const printLink = () =>
      screen.queryByRole('link', { name: 'Print a label for Black ink 700 ml' });

    it('managers: the code and a print button to the labels page with this item chosen', async () => {
      await renderView('manager');
      expect(qrImage().tagName.toLowerCase()).toBe('svg');
      expect(printLink()?.getAttribute('href')).toMatch(
        new RegExp(`^/c/items/labels/?\\?item=${ID}&company=${C}$`),
      );
    });

    it('read-only: printing is a read, so the button stays', async () => {
      await renderView('manager', entitlement('read_only'));
      expect(printLink()).not.toBeNull();
    });

    it('employees see the code, without the print button; archived items have no button', async () => {
      const employee = await renderView('employee');
      expect(qrImage()).toBeTruthy();
      expect(printLink()).toBeNull();
      employee.unmount();
      state.item = { ...itemDoc(), status: 'archived' };
      await renderView('manager');
      expect(qrImage()).toBeTruthy();
      expect(printLink()).toBeNull();
    });
  });

  describe('Stock count request (D-093, D-109)', () => {
    it('managers: a secondary button that opens the sheet for this item', async () => {
      await renderView('manager');
      const ask = screen.getByRole('button', { name: 'Stock count request' });
      expect(ask.className).not.toContain('bg-primary');
      fireEvent.click(ask);
      expect(screen.getByRole('dialog', { name: /^Stock count request for “/ })).toBeTruthy();
      expect(screen.getByText('This item.')).toBeTruthy();
    });

    it('read-only: shown, off, with why', async () => {
      await renderView('manager', entitlement('read_only'));
      const ask = screen.getByRole('button', { name: 'Stock count request' });
      expect((ask as HTMLButtonElement).disabled).toBe(true);
      expect(document.getElementById(ask.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
        'Your trial has ended, so requests are turned off.',
      );
    });

    it('employees, and archived items, have none', async () => {
      const employee = await renderView('employee');
      expect(screen.queryByRole('button', { name: 'Stock count request' })).toBeNull();
      employee.unmount();
      state.item = { ...itemDoc(), status: 'archived' };
      await renderView('manager');
      expect(screen.queryByRole('button', { name: 'Stock count request' })).toBeNull();
    });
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

describe('the order link (D-097)', () => {
  const LINK = 'https://www.amazon.ca/dp/B0123';
  const where = () => within(screen.getByRole('region', { name: 'Stock' }));

  it('Details shows the host as a link to a new tab; the item card has no order button (D-129)', async () => {
    state.item = itemDoc({ orderLink: LINK });
    const { container } = await renderView('employee');
    const details = screen.getByText('Order link', { selector: 'dt' }).nextElementSibling;
    const link = within(details as HTMLElement).getByRole('link');
    expect(link.textContent).toBe('amazon.ca (opens in a new tab)');
    expect(link.getAttribute('href')).toBe(LINK);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer nofollow');
    expect(where().queryByRole('link')).toBeNull();
    // The full address is never shown as text.
    expect(container.textContent).not.toContain('/dp/B0123');
    await expectNoAxeViolations(container);
  });

  it('Out of stock, in stock and archived items: only the Details link (D-129)', async () => {
    state.item = itemDoc({ orderLink: LINK, quantity: 0, lowStock: true });
    const out = await renderView();
    expect(where().queryByRole('link')).toBeNull();
    expect(screen.getByRole('link', { name: /amazon\.ca/ })).toBeTruthy();
    out.unmount();
    state.item = itemDoc({ orderLink: LINK, quantity: 10, lowStock: false });
    const ok = await renderView();
    expect(where().queryByRole('link')).toBeNull();
    expect(screen.getByRole('link', { name: /amazon\.ca/ })).toBeTruthy();
    ok.unmount();
    state.item = itemDoc({ orderLink: LINK, status: 'archived' });
    await renderView();
    expect(where().queryByRole('link')).toBeNull();
    expect(screen.getByRole('link', { name: /amazon\.ca/ })).toBeTruthy();
  });

  it('without one: no row and no button, even when low (D-119)', async () => {
    await renderView();
    expect(hasRow('Order link')).toBe(false);
    expect(screen.queryByRole('link', { name: /Where to order|opens in a new tab/ })).toBeNull();
    expect(where().queryByRole('link')).toBeNull();
  });

  it('a stored javascript: address never becomes a link: the item is refused as malformed', async () => {
    state.item = itemDoc({ orderLink: 'javascript:alert(1)' });
    const { container } = await renderView();
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
    expect(screen.queryByRole('heading', { level: 1, name: 'Black ink 700 ml' })).toBeNull();
  });
});

describe('usage (D-101)', () => {
  it('a Usage card for every member, after the stock card and Details (D-139)', async () => {
    const { container } = await renderView('employee');
    const usage = screen.getByRole('region', { name: 'Usage' });
    expect(usage.textContent).toContain('12 each');
    const order = [...container.querySelectorAll('section[aria-label], section[aria-labelledby]')]
      .map((s) => s.getAttribute('aria-label') ?? s.querySelector('h2')?.textContent)
      .filter((label) => ['Stock', 'Usage', 'Details'].includes(label ?? ''));
    expect(order).toEqual(['Stock', 'Details', 'Usage']);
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

  it('"Edit item details" on (D-135): an employee gets Edit, and nothing else of the managers\' set', async () => {
    header.switches = {
      addItems: true,
      editItems: true,
      setStockLevels: true,
      addCustomFields: true,
      receiveDeliveries: true,
    };
    try {
      const employee = await renderView('employee');
      expect(screen.getByRole('link', { name: 'Edit' }).getAttribute('href')).toMatch(
        new RegExp(`^/c/items/edit/?\\?item=${ID}&company=${C}$`),
      );
      expect(screen.queryByRole('button', { name: 'Stock count request' })).toBeNull();
      expect(screen.queryByRole('button', { name: /More actions for/ })).toBeNull();
      employee.unmount();
      // Read-only names its reason elsewhere; Edit isn't offered.
      await renderView('employee', entitlement('read_only'));
      expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull();
    } finally {
      header.switches = {
        addItems: true,
        editItems: false,
        setStockLevels: true,
        addCustomFields: true,
        receiveDeliveries: true,
      };
    }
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
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Black ink 700 ml' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive item' }));
    // The same words as the Items row (D-154).
    const dialog = screen.getByRole('dialog', { name: 'Archive “Black ink 700 ml”?' });
    expect(within(dialog).getByText(ARCHIVE_ITEM_MESSAGES.body(false))).toBeTruthy();
    state.item = itemDoc({ status: 'archived', version: 3 });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Archive item' }));
      await Promise.resolve();
    });
    expect(state.archive).toHaveBeenCalledWith(C, ID);
    await screen.findByText(DETAIL_MESSAGES.archived);
    expect(screen.getByText(ARCHIVE_ITEM_MESSAGES.done('Black ink 700 ml'))).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Restore' })).toBeTruthy();
  });

  it('an item on order can’t be archived: Archive is off, saying why (D-125 §8.5)', async () => {
    state.item = itemDoc({
      procurement: {
        state: 'ordered',
        requestId: 'reqAAAAAAAAAAAAAAAA1',
        orderedAt: ts(),
        expectedArrivalDate: '2026-11-05',
        overdueFrom: ts(),
      },
    });
    await renderView();
    // Archive is in "⋯" (D-129): there, off, saying why.
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Black ink 700 ml' }));
    const archive = screen.getByRole('menuitem', { name: /^Archive/ });
    expect(archive.getAttribute('aria-disabled')).toBe('true');
    const why = screen.getByText('This item is on order. Receive or cancel the order first.');
    expect(archive.getAttribute('aria-describedby')).toBe(why.id);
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

describe('stock (D-084, D-087)', () => {
  const update = () => screen.queryByRole('button', { name: 'Update' });
  const inStock = () => screen.getByRole('region', { name: 'Stock' });

  it('every member of a company with full access gets the Update button', async () => {
    const employee = await renderView('employee');
    expect(update()).not.toBeNull();
    await expectNoAxeViolations(employee.container);
    employee.unmount();
    await renderView('manager');
    expect(update()).not.toBeNull();
  });

  it('archived items and read-only companies get the notice instead', async () => {
    state.item = itemDoc({ status: 'archived' });
    const archived = await renderView('employee');
    expect(update()).toBeNull();
    expect(screen.getByText(DETAIL_MESSAGES.archived)).toBeTruthy();
    archived.unmount();
    state.item = itemDoc();
    const readOnly = await renderView('employee', entitlement('read_only'));
    expect(update()).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe(STOCK_MESSAGES.readOnly);
    await expectNoAxeViolations(readOnly.container);
  });

  it('a save updates the quantity, the status pill and History from the result, with no read', async () => {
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
    // The status pill is under the name (D-114: not repeated in the stock card).
    const title = () =>
      within(
        screen.getByRole('heading', { level: 1, name: 'Black ink 700 ml' })
          .parentElement as HTMLElement,
      );
    expect(inStock().textContent).toContain('3 each');
    expect(title().getByText('Low stock')).toBeTruthy();
    const reads = state.reads;
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Quantity'), { target: { value: '8' } });
    await act(async () => {
      fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
      await Promise.resolve();
    });
    expect(inStock().textContent).toContain('8 each');
    // The pill: "Low stock" is gone, and it says "In stock".
    expect(title().queryByText('Low stock')).toBeNull();
    expect(title().getByText('In stock')).toBeTruthy();
    expect(screen.getByText('Added 5 each. Now 8 each.')).toBeTruthy();
    expect(state.reads).toBe(reads);
    const history = screen.getByRole('region', { name: 'History (stub)' });
    expect(within(history).getByText(`movement:mv_${'A'.repeat(20)}`)).toBeTruthy();
  });

  it('a conflict reads the item once, quietly, and the page follows', async () => {
    state.adjust.mockRejectedValueOnce(new Error('QUANTITY_CHANGED [409]'));
    await renderView('employee');
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Quantity'), { target: { value: '2' } });
    const reads = state.reads;
    state.item = itemDoc({ quantity: 1 });
    await act(async () => {
      fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(state.reads).toBe(reads + 1);
    expect(inStock().textContent).toContain('1 each');
    expect(screen.queryByText('Loading the item…')).toBeNull();
    expect(dialog.getByText(/changed to 1 each/)).toBeTruthy();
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

describe('a correction from History (D-091)', () => {
  it('managers who can write may correct; the page follows the result, and History gets it at once', async () => {
    const employee = await renderView('employee');
    expect(screen.getByTestId('history-can-correct').textContent).toBe('false');
    employee.unmount();
    const readOnly = await renderView('manager', entitlement('read_only'));
    expect(screen.getByTestId('history-can-correct').textContent).toBe('false');
    readOnly.unmount();
    await renderView('manager');
    expect(screen.getByTestId('history-can-correct').textContent).toBe('true');
    const reads = state.reads;
    fireEvent.click(screen.getByRole('button', { name: 'Simulate a correction' }));
    const stock = screen.getByRole('region', { name: 'Stock' });
    expect(stock.textContent).toContain('5 each');
    const history = screen.getByRole('region', { name: 'History (stub)' });
    expect(within(history).getByText('movement:corr_mvAAAAAAAAAAAAAAAAAAAA')).toBeTruthy();
    expect(state.reads).toBe(reads);
  });
});

describe('the photo (D-094)', () => {
  const PHOTO = {
    intentId: 'intentAAAAAAAAAAAAA1',
    url: 'https://firebasestorage.googleapis.com/v0/b/demo.appspot.com/o/p?alt=media&token=0f8fad5b-d9cb-469f-a165-70867728950e',
    thumbUrl:
      'https://firebasestorage.googleapis.com/v0/b/demo.appspot.com/o/t?alt=media&token=0f8fad5b-d9cb-469f-a165-70867728950e',
    width: 1600,
    height: 1200,
    sizeBytes: 1000,
    thumbSizeBytes: 100,
    uploadedBy: 'aliceUid01',
    uploadedAt: ts(),
  };
  /** The Photo menu's items (D-099), or none when there is no menu. */
  const controls = async () => {
    const menu = screen.queryByRole('button', { name: 'Photo options for Black ink 700 ml' });
    if (menu === null) return [];
    fireEvent.click(menu);
    await act(async () => {
      await Promise.resolve();
    });
    const items = screen.getAllByRole('menuitem').map((item) => item.textContent);
    fireEvent.click(menu);
    return items;
  };
  const thumbSrc = () =>
    screen
      .getByRole('button', { name: 'View the photo of Black ink 700 ml' })
      .querySelector('img')
      ?.getAttribute('src');

  it('every member who can write gets the controls, employees included', async () => {
    const employee = await renderView('employee');
    expect(await controls()).toEqual(['Add photo']);
    employee.unmount();
    state.item = itemDoc({ photo: PHOTO });
    await renderView('manager');
    expect(thumbSrc()).toBe(PHOTO.thumbUrl);
    expect(await controls()).toEqual(['Replace photo', 'Remove photo']);
  });

  it('read-only, or an archived item: the photo shows, without controls', async () => {
    state.item = itemDoc({ photo: PHOTO });
    const readOnly = await renderView('manager', entitlement('read_only'));
    expect(thumbSrc()).toBe(PHOTO.thumbUrl);
    expect(await controls()).toEqual([]);
    expect(document.querySelector('input[type="file"]')).toBeNull();
    readOnly.unmount();
    state.item = itemDoc({ photo: PHOTO, status: 'archived' });
    await renderView('employee');
    expect(thumbSrc()).toBe(PHOTO.thumbUrl);
    expect(await controls()).toEqual([]);
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });
});

describe('while the switches load (D-138)', () => {
  it('an employee gets no Edit yet, even where editing will be on; a manager has it at once', async () => {
    header.switches = undefined;
    try {
      const employee = await renderView('employee');
      expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull();
      employee.unmount();
      await renderView('manager');
      expect(screen.getByRole('link', { name: 'Edit' })).toBeTruthy();
    } finally {
      header.switches = {
        addItems: true,
        editItems: false,
        setStockLevels: true,
        addCustomFields: true,
        receiveDeliveries: true,
      };
    }
  });
});

describe('unit cost (D-136)', () => {
  const SWITCHES = {
    addItems: true,
    editItems: false,
    setStockLevels: true,
    addCustomFields: true,
    receiveDeliveries: true,
    seeItemCosts: false,
  };
  const tree = (role: 'manager' | 'employee') => (
    <CompanyContext value={{ companyId: C, role }}>
      <EntitlementContext value={{ entitlement: entitlement('full'), refresh: vi.fn() }}>
        <ItemDetailView />
      </EntitlementContext>
    </CompanyContext>
  );

  beforeEach(() => {
    header.currency = 'USD';
    header.switches = { ...SWITCHES };
  });

  it('a manager: "$12.50 per each", whatever the switch says', async () => {
    costMock.value = { state: 'ready', minor: 1250 };
    const { container } = await renderView('manager');
    expect(row('Unit cost')).toBe('$12.50 per each');
    expect(costMock.enabled.every(Boolean)).toBe(true);
    await expectNoAxeViolations(container);
  });

  it('the company currency labels it, never converts it: CAD shows CA$12.50', async () => {
    header.currency = 'CAD';
    costMock.value = { state: 'ready', minor: 1250 };
    await renderView('manager');
    expect(row('Unit cost')).toBe('CA$12.50 per each');
  });

  it('a manager with no cost: "—" and Edit, to the edit page', async () => {
    const { container } = await renderView('manager');
    const term = screen.getByText('Unit cost', { selector: 'dt' });
    const value = term.nextElementSibling as HTMLElement;
    expect(value.textContent).toContain('—');
    const edit = within(value).getByRole('link', { name: 'Edit the unit cost' });
    expect(edit.getAttribute('href')).toContain('edit');
    await expectNoAxeViolations(container);
  });

  it('an employee with "See item costs" off: no row, and no read', async () => {
    costMock.value = { state: 'ready', minor: 1250 };
    await renderView('employee');
    expect(hasRow('Unit cost')).toBe(false);
    expect(costMock.enabled.some(Boolean)).toBe(false);
  });

  it('an employee with it on sees the cost; with no cost, no row (and never Edit)', async () => {
    header.switches = { ...SWITCHES, seeItemCosts: true };
    costMock.value = { state: 'ready', minor: 1250 };
    const { unmount } = await renderView('employee');
    expect(row('Unit cost')).toBe('$12.50 per each');
    unmount();
    costMock.value = { state: 'ready', minor: null };
    await renderView('employee');
    expect(hasRow('Unit cost')).toBe(false);
  });

  it('live both ways: on shows it, off takes it away, without a reload', async () => {
    costMock.value = { state: 'ready', minor: 1250 };
    const view = await renderView('employee');
    expect(hasRow('Unit cost')).toBe(false);
    header.switches = { ...SWITCHES, seeItemCosts: true };
    view.rerender(tree('employee'));
    expect(row('Unit cost')).toBe('$12.50 per each');
    header.switches = { ...SWITCHES, seeItemCosts: false };
    view.rerender(tree('employee'));
    expect(hasRow('Unit cost')).toBe(false);
    expect(costMock.enabled.at(-1)).toBe(false);
  });

  it('nothing cost-related before the switches load (D-138), nor while the cost loads', async () => {
    header.switches = undefined;
    costMock.value = { state: 'ready', minor: 1250 };
    const { unmount } = await renderView('employee');
    expect(hasRow('Unit cost')).toBe(false);
    expect(costMock.enabled.some(Boolean)).toBe(false);
    unmount();
    costMock.value = { state: 'loading' };
    await renderView('manager');
    expect(hasRow('Unit cost')).toBe(false);
  });

  it('nothing before the currency is known', async () => {
    header.currency = undefined;
    costMock.value = { state: 'ready', minor: 1250 };
    await renderView('manager');
    expect(hasRow('Unit cost')).toBe(false);
  });
});

describe('opened from a QR label (D-179)', () => {
  it('focus goes to the item’s name; nothing opens by itself', async () => {
    state.search = new URLSearchParams({ company: C, item: ID, from: 'scan' });
    await renderView('employee');
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    expect(document.activeElement?.textContent).toBe('Black ink 700 ml');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: /^Update/ })).toBeTruthy();
  });

  it('opened any other way, focus stays put', async () => {
    await renderView('employee');
    expect(document.activeElement).not.toBe(screen.getByRole('heading', { level: 1 }));
  });
});
