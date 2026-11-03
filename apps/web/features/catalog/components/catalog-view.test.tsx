import type { GetEntitlementResult, ReferenceKind } from '@pilotbin/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';
import type { EntriesState, ReferenceEntry } from '../queries/use-reference-entries';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const state = vi.hoisted(() => ({
  entries: new Map<string, unknown>(),
  hookCalls: [] as string[],
  refresh: vi.fn(),
  remember: vi.fn(),
  api: {
    createReferenceEntry: vi.fn(),
    updateReferenceEntry: vi.fn(),
    archiveReferenceEntry: vi.fn(),
    restoreReferenceEntry: vi.fn(),
  },
}));

vi.mock('../queries/use-reference-entries', () => ({
  useReferenceEntries: (_companyId: string, kind: string) => {
    state.hookCalls.push(kind);
    return state.entries.get(kind) ?? { state: 'loading' };
  },
}));
vi.mock('../api/catalog-client', () => state.api);
vi.mock('../../items/queries/reference-names', () => ({ rememberReferenceName: state.remember }));
vi.mock('../queries/use-custom-fields', () => ({
  useCustomFields: () => ({ state: 'ready', active: [], archived: [] }),
}));

import { CatalogView } from './catalog-view';

const entry = (name: string, extra: Partial<ReferenceEntry> = {}): ReferenceEntry => ({
  id: name.replace(/\W/g, '').padEnd(20, 'A').slice(0, 20),
  name,
  status: 'active',
  version: 1,
  ...extra,
});
const ready = (active: ReferenceEntry[], archived: ReferenceEntry[] = []): EntriesState => ({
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
    showTrialBanner: accessMode === 'read_only',
  } satisfies GetEntitlementResult,
});

function renderView(role: 'manager' | 'employee' = 'manager', ent = entitlement('full')) {
  return render(
    <CompanyContext value={{ companyId: C, role }}>
      <EntitlementContext value={{ entitlement: ent, refresh: state.refresh }}>
        <CatalogView />
      </EntitlementContext>
    </CompanyContext>,
  );
}

const set = (kind: ReferenceKind, value: EntriesState) => {
  state.entries.set(kind, value);
};
const dialog = () => screen.getByRole('dialog');
const field = (label: RegExp) => within(dialog()).getByLabelText(label);
const type = (label: RegExp, value: string) => {
  fireEvent.change(field(label), { target: { value } });
};
const failure = (code: string) => new Error(`${code} [409]`);
/** Fires an event and lets the mocked call settle. */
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
  state.entries.clear();
  state.hookCalls = [];
  state.refresh.mockReset();
  state.remember.mockReset();
  for (const fn of Object.values(state.api)) fn.mockReset();
  for (const spy of consoleSpies) spy.mockClear();
  set(
    'category',
    ready([entry('Paint'), entry('Brushes')], [entry('Old stock', { status: 'archived' })]),
  );
  set(
    'supplier',
    ready([
      entry('Acme Paints', {
        contactName: 'Pat Lee',
        email: 'orders@acme.example',
        phone: '416 555 0100',
      }),
    ]),
  );
  set('location', ready([]));
});

describe('who sees the catalog', () => {
  it('an employee gets the managers-only notice: no list, no read, no call', () => {
    renderView('employee');
    expect(screen.getByRole('status').textContent).toBe(
      'Only managers can manage categories, suppliers, locations and custom fields.',
    );
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(state.hookCalls).toEqual([]);
  });

  it('a manager sees the categories first, active ones, and the archived ones folded away', async () => {
    const { container } = renderView();
    expect(screen.getByRole('tab', { name: 'Categories' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    const list = screen.getByRole('list', { name: 'Categories' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([expect.stringContaining('Paint'), expect.stringContaining('Brushes')]);
    expect(screen.getByText('Archived categories').parentElement?.textContent).toBe(
      'Archived categories1',
    );
    expect(screen.getByRole('button', { name: 'Restore Old stock' })).toBeTruthy();
    await expectNoAxeViolations(container);
  });
});

describe('tabs', () => {
  it('arrow keys, Home and End move between lists and focus the tab', () => {
    renderView();
    const categories = screen.getByRole('tab', { name: 'Categories' });
    fireEvent.keyDown(categories, { key: 'ArrowRight' });
    const suppliers = screen.getByRole('tab', { name: 'Suppliers' });
    expect(suppliers.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(suppliers);
    expect(screen.getByText('Pat Lee · orders@acme.example · 416 555 0100')).toBeTruthy();
    fireEvent.keyDown(suppliers, { key: 'End' });
    const fields = screen.getByRole('tab', { name: 'Custom fields' });
    expect(fields.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(fields, { key: 'ArrowLeft' });
    expect(screen.getByRole('tab', { name: 'Locations' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Locations' }), { key: 'ArrowRight' });
    fireEvent.keyDown(fields, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(categories);
    // Only the selected tab is in the tab order.
    expect(screen.getAllByRole('tab').map((tab) => tab.getAttribute('tabindex'))).toEqual([
      '0',
      '-1',
      '-1',
      '-1',
    ]);
  });

  it('an empty list says so and offers to add one', async () => {
    const { container } = renderView();
    fireEvent.click(screen.getByRole('tab', { name: 'Locations' }));
    expect(screen.getByText(/No locations yet\. Add one to use it on your items\./)).toBeTruthy();
    await expectNoAxeViolations(container);
  });
});

describe('adding', () => {
  it('checks fields with the shared schemas before calling', async () => {
    renderView();
    fireEvent.click(screen.getByRole('tab', { name: 'Suppliers' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add supplier' }));
    type(/^Email/, 'not an email');
    fireEvent.submit(within(dialog()).getByRole('button', { name: 'Add supplier' }));
    expect(field(/^Name/).getAttribute('aria-invalid')).toBe('true');
    expect(field(/^Email/).getAttribute('aria-invalid')).toBe('true');
    expect(
      within(dialog()).getByText('Enter an email address, like orders@example.com.'),
    ).toBeTruthy();
    expect(state.api.createReferenceEntry).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(document.activeElement).toBe(field(/^Name/));
    });
  });

  it('sends normalized values, omits blank optional fields, and reports success', async () => {
    state.api.createReferenceEntry.mockResolvedValue({ id: 'x'.repeat(20), created: true });
    renderView();
    fireEvent.click(screen.getByRole('tab', { name: 'Suppliers' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add supplier' }));
    type(/^Name/, '  Maple   Supply ');
    type(/^Email/, ' Sales@Maple.EXAMPLE ');
    await settle(() => {
      fireEvent.submit(within(dialog()).getByRole('button', { name: 'Add supplier' }));
    });
    expect(state.api.createReferenceEntry).toHaveBeenCalledWith(C, expect.any(String), {
      kind: 'supplier',
      name: 'Maple Supply',
      email: 'sales@maple.example',
    });
    expect(screen.getByRole('status').textContent).toBe('Added “Maple Supply”.');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a retry of the same add reuses its requestId', async () => {
    state.api.createReferenceEntry
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ id: 'x'.repeat(20), created: false });
    renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Add category' }));
    type(/^Name/, 'Primers');
    const submit = () => within(dialog()).getByRole('button', { name: 'Add category' });
    await settle(() => {
      fireEvent.submit(submit());
    });
    expect(within(dialog()).getByRole('alert').textContent).toContain("That didn't work");
    await settle(() => {
      fireEvent.submit(submit());
    });
    const [first, second] = state.api.createReferenceEntry.mock.calls;
    expect(first?.[1]).toBe(second?.[1]);
  });

  it.each([
    ['NAME_TAKEN', "There's already a category called “Paint”. Choose another name."],
    [
      'NAME_TAKEN_ARCHIVED',
      'An archived category already uses the name “Paint”. Restore it from Archived, or choose another name.',
    ],
    ['ENTRY_LIMIT_REACHED', "You've reached the limit of 500 categories, archived ones included."],
  ])('%s keeps the dialog open with a clear message', async (code, message) => {
    state.api.createReferenceEntry.mockRejectedValue(failure(code));
    renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Add category' }));
    type(/^Name/, 'Paint');
    await settle(() => {
      fireEvent.submit(within(dialog()).getByRole('button', { name: 'Add category' }));
    });
    const alert = within(dialog()).getByRole('alert');
    expect(alert.textContent).toBe(message);
    expect(document.activeElement).toBe(alert);
  });
});

describe('editing', () => {
  it('sends only what changed, null for a cleared field, with the version it started from', async () => {
    state.api.updateReferenceEntry.mockResolvedValue({ version: 4, changed: true });
    set(
      'supplier',
      ready([
        entry('Acme Paints', { version: 3, email: 'orders@acme.example', phone: '416 555 0100' }),
      ]),
    );
    renderView();
    fireEvent.click(screen.getByRole('tab', { name: 'Suppliers' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit Acme Paints' }));
    expect((field(/^Email/) as HTMLInputElement).value).toBe('orders@acme.example');
    type(/^Phone/, '');
    type(/^Contact name/, 'Sam');
    await settle(() => {
      fireEvent.submit(within(dialog()).getByRole('button', { name: 'Save' }));
    });
    expect(state.api.updateReferenceEntry).toHaveBeenCalledWith(
      C,
      'supplier',
      'AcmePaintsAAAAAAAAAA',
      3,
      { contactName: 'Sam', phone: null },
    );
    expect(screen.getByRole('status').textContent).toBe('Saved “Acme Paints”.');
  });

  it('no change: no call', async () => {
    renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Paint' }));
    await settle(() => {
      fireEvent.submit(within(dialog()).getByRole('button', { name: 'Save' }));
    });
    expect(state.api.updateReferenceEntry).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toBe('No changes to save.');
  });

  it('a stale version asks to close and try again', async () => {
    state.api.updateReferenceEntry.mockRejectedValue(failure('STALE_VERSION'));
    renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Paint' }));
    type(/^Name/, 'Paints');
    await settle(() => {
      fireEvent.submit(within(dialog()).getByRole('button', { name: 'Save' }));
    });
    expect(within(dialog()).getByRole('alert').textContent).toBe(
      'Someone else changed this category while you were editing. Close this and try again.',
    );
  });
});

describe('archive and restore', () => {
  it('archiving asks first and says the name stays reserved', async () => {
    state.api.archiveReferenceEntry.mockResolvedValue({ changed: true });
    renderView();
    // Categories and locations: Archive is in the row's menu (D-109).
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Paint' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(within(dialog()).getByText(/Its name stays reserved\./)).toBeTruthy();
    await settle(() => {
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Archive' }));
    });
    expect(state.api.archiveReferenceEntry).toHaveBeenCalledWith(C, 'category', entry('Paint').id);
    expect(screen.getByRole('status').textContent).toBe('Archived “Paint”.');
  });

  it('restoring calls at once; a refusal is shown', async () => {
    state.api.restoreReferenceEntry.mockRejectedValue(failure('NAME_TAKEN'));
    renderView();
    await settle(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Restore Old stock' }));
    });
    expect(state.api.restoreReferenceEntry).toHaveBeenCalledWith(
      C,
      'category',
      entry('Old stock').id,
    );
    expect(screen.getByRole('alert').textContent).toContain('called “Old stock”');
  });

  it('a read-only company shows the lists with every action off, and says why', async () => {
    const { container } = renderView('manager', entitlement('read_only'));
    expect(screen.getByRole('alert').textContent).toBe(
      'Your trial has ended, so changes are turned off. You can still view these lists.',
    );
    expect(screen.queryByRole('button', { name: /^(Add|Edit|Archive|Restore)/ })).toBeNull();
    // Only the row menus remain, with Stock count request off inside (D-109).
    expect(screen.getByRole('list', { name: 'Categories' })).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  describe('Stock count request (D-093, D-109)', () => {
    it("a category's row: Edit, then a menu with Stock count request and Archive; Ask opens the sheet", async () => {
      const { container } = renderView();
      const menu = screen.getByRole('button', { name: 'More actions for Paint' });
      expect(menu.getAttribute('aria-haspopup')).toBe('menu');
      fireEvent.click(menu);
      expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
        'Stock count request',
        'Archive',
      ]);
      await expectNoAxeViolations(container);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Stock count request' }));
      expect(screen.getByRole('dialog', { name: 'Stock count request for “Paint”' })).toBeTruthy();
      expect(screen.getByText('Every active item in this category, as it is now.')).toBeTruthy();
    });

    it('a location too; a supplier menu has Archive only, no Stock count request (D-157)', () => {
      set('location', ready([entry('Back room')]));
      renderView();
      fireEvent.click(screen.getByRole('tab', { name: 'Locations' }));
      expect(screen.getAllByRole('button', { name: /^More actions for / }).length).toBeGreaterThan(
        0,
      );
      fireEvent.click(screen.getByRole('tab', { name: 'Suppliers' }));
      const [first] = screen.getAllByRole('button', { name: /^More actions for / });
      fireEvent.click(first as HTMLElement);
      expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Archive']);
    });

    it('read-only: Stock count request is in the menu, off, with why; choosing it opens nothing', () => {
      renderView('manager', entitlement('read_only'));
      fireEvent.click(screen.getByRole('button', { name: 'More actions for Paint' }));
      const [ask, ...rest] = screen.getAllByRole('menuitem');
      expect(rest).toEqual([]);
      expect(ask?.getAttribute('aria-disabled')).toBe('true');
      const why = ask?.getAttribute('aria-describedby') ?? '';
      expect(document.getElementById(why)?.textContent).toBe(
        'Your trial has ended, so requests are turned off.',
      );
      fireEvent.click(ask as HTMLElement);
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('an entitlement refusal re-reads the access mode', async () => {
    state.api.archiveReferenceEntry.mockRejectedValue(failure('ENTITLEMENT_READ_ONLY'));
    renderView();
    // Categories and locations: Archive is in the row's menu (D-109).
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Brushes' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    await settle(() => {
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Archive' }));
    });
    expect(state.refresh).toHaveBeenCalled();
  });
});

describe('the item screens follow at once (D-082)', () => {
  it('add, rename, archive and restore each update the names copy; no read, nothing on failure', async () => {
    state.api.createReferenceEntry.mockResolvedValue({ id: 'locationNEWAAAAAAAA1', created: true });
    state.api.updateReferenceEntry.mockResolvedValue({ version: 2, changed: true });
    state.api.archiveReferenceEntry.mockResolvedValue({ changed: true });
    state.api.restoreReferenceEntry
      .mockRejectedValueOnce(failure('NAME_TAKEN'))
      .mockResolvedValueOnce({ changed: true });
    renderView();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Paint' }));
    type(/^Name/, 'Paints');
    await settle(() => {
      fireEvent.submit(within(dialog()).getByRole('button', { name: 'Save' }));
    });
    expect(state.remember).toHaveBeenLastCalledWith(C, 'category', entry('Paint').id, {
      name: 'Paints',
      status: 'active',
    });

    // Categories and locations: Archive is in the row's menu (D-109).
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Brushes' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    await settle(() => {
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Archive' }));
    });
    expect(state.remember).toHaveBeenLastCalledWith(C, 'category', entry('Brushes').id, {
      name: 'Brushes',
      status: 'archived',
    });

    const calls = state.remember.mock.calls.length;
    await settle(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Restore Old stock' }));
    });
    expect(state.remember).toHaveBeenCalledTimes(calls);
    await settle(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Restore Old stock' }));
    });
    expect(state.remember).toHaveBeenLastCalledWith(C, 'category', entry('Old stock').id, {
      name: 'Old stock',
      status: 'active',
    });

    fireEvent.click(screen.getByRole('tab', { name: 'Locations' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add location' }));
    type(/^Name/, 'Back room');
    await settle(() => {
      fireEvent.submit(within(dialog()).getByRole('button', { name: 'Add location' }));
    });
    expect(state.remember).toHaveBeenLastCalledWith(C, 'location', 'locationNEWAAAAAAAA1', {
      name: 'Back room',
      status: 'active',
    });
    expect(state.remember).toHaveBeenCalledTimes(4);
  });

  it('a refused add or an unchanged save leaves the copy alone', async () => {
    state.api.createReferenceEntry.mockRejectedValue(failure('NAME_TAKEN'));
    renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Add category' }));
    type(/^Name/, 'Paint');
    await settle(() => {
      fireEvent.submit(within(dialog()).getByRole('button', { name: 'Add category' }));
    });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit Paint' }));
    await settle(() => {
      fireEvent.submit(within(dialog()).getByRole('button', { name: 'Save' }));
    });
    expect(state.remember).not.toHaveBeenCalled();
  });
});
