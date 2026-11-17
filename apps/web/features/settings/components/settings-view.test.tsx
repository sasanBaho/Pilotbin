import type { CompanyDoc, GetEntitlementResult } from '@pilotbin/shared';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';
import { sectionValues } from '../settings-model';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

function company(version: number, overrides: Partial<CompanyDoc> = {}): CompanyDoc {
  return {
    name: 'Acme Signs',
    timezone: 'America/Toronto',
    settings: {
      units: [
        { label: 'each', precision: 0 },
        { label: 'box', precision: 0 },
      ],
      allowNegativeStock: false,
      followUp: { minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 5 },
      lowStock: { digest: false },
      notificationDefaults: {},
    },
    version,
    ...overrides,
  } as unknown as CompanyDoc;
}

const state: { company: unknown; hookCalls: number; [key: string]: unknown } & {
  refresh: ReturnType<typeof vi.fn<() => void>>;
  api: Record<
    'updateCompany' | 'updateCompanySettings' | 'readCompanyFromServer',
    ReturnType<typeof vi.fn>
  >;
} = vi.hoisted(() => ({
  company: { state: 'loading' },
  hookCalls: 0,
  refresh: vi.fn(),
  api: {
    updateCompany: vi.fn(),
    updateCompanySettings: vi.fn(),
    readCompanyFromServer: vi.fn(),
  },
}));

vi.mock('../queries/use-company-settings', () => ({
  useCompanySettings: () => {
    state.hookCalls += 1;
    return state.company;
  },
}));
vi.mock('../api/settings-client', () => state.api);
// D-180: the My notifications card has its own tests.
vi.mock('../queries/use-my-notifications', () => ({
  useMyNotifications: () => ({ state: 'loading' }),
}));
const lifecycle = vi.hoisted(() => ({ deactivate: vi.fn(), reactivate: vi.fn() }));
vi.mock('../../company/api/lifecycle-client', () => ({
  deactivateCompany: lifecycle.deactivate,
  reactivateCompany: lifecycle.reactivate,
}));

// D-200: the Company card's "Create a company" reads the subscription of a Premium company.
const premiumSub = vi.hoisted(() => ({ value: { state: 'loading' }, enabled: false }));
vi.mock('../../billing/queries/use-subscription', () => ({
  useSubscription: (_companyId: string, enabled: boolean) => {
    premiumSub.enabled = enabled;
    return enabled ? premiumSub.value : { state: 'loading' };
  },
}));

// Billing and plan's own content has its tests (billing-view.test.tsx); here it never loads.
const billingPlans = vi.hoisted(() => vi.fn(() => new Promise(() => undefined)));
vi.mock('../../billing/api/billing-client', () => ({
  getBillingPlans: billingPlans,
  createCheckoutSession: vi.fn(),
  createPortalSession: vi.fn(),
  goToStripe: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('../../auth/auth-provider', () => ({
  useAuth: () => ({ status: 'signed_in', user: { uid: 'alice' }, emailVerified: true }),
}));

import { SettingsView } from './settings-view';

const ready = (doc: CompanyDoc) => ({
  state: 'ready',
  company: { version: doc.version, values: sectionValues(doc) },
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

function tree(role: 'manager' | 'employee', ent: EntitlementState) {
  return (
    <CompanyContext value={{ companyId: C, role }}>
      <EntitlementContext value={{ entitlement: ent, refresh: state.refresh }}>
        <SettingsView />
      </EntitlementContext>
    </CompanyContext>
  );
}

function renderView(role: 'manager' | 'employee' = 'manager', ent = entitlement('full')) {
  const result = render(tree(role, ent));
  return {
    ...result,
    /** A new live company snapshot. */
    live: (doc: CompanyDoc) => {
      state.company = ready(doc);
      result.rerender(tree(role, ent));
    },
  };
}

/** Opens a Settings section as its menu link does (one at a time since 2026-11-16). */
function openCard(id: string) {
  act(() => {
    window.history.replaceState(null, '', `#${id}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}
/** The below-zero switch, its section opened. */
const stockSwitch = () => {
  openCard('stock');
  return screen.getByRole('switch', { name: 'Allow stock to go below zero' });
};
/** A card by its name, opening its section first if it's hidden. */
const section = (name: string) => {
  const region = screen.getByRole('region', { name, hidden: true });
  if (region.closest('[hidden]') !== null) openCard(region.id.replace(/^settings-/, ''));
  return screen.getByRole('region', { name });
};
const saveIn = (name: string) => within(section(name)).getByRole('button', { name: 'Save' });
const valueOf = (element: HTMLElement) => (element as HTMLInputElement).value;
/** Disabled itself or through a disabled fieldset. */
const isDisabled = (element: HTMLElement) => element.matches(':disabled');
const isChecked = (element: HTMLElement) => (element as HTMLInputElement).checked;
const descriptionOf = (element: HTMLElement) =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
const stale = () => new Error('STALE_VERSION [400]');
const consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map((method) =>
  vi.spyOn(console, method as 'log').mockImplementation(() => undefined),
);

beforeEach(() => {
  window.history.replaceState(null, '', window.location.pathname);
  state.company = ready(company(3));
  state.hookCalls = 0;
  state.refresh.mockReset();
  for (const fn of Object.values(state.api)) fn.mockReset();
  for (const spy of consoleSpies) spy.mockClear();
});

describe('who sees the settings', () => {
  it('an employee gets the managers-only notice: no form, no company read, no call', () => {
    renderView('employee');
    expect(screen.getByRole('status').textContent).toContain(
      'Only managers can change company settings.',
    );
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(state.hookCalls).toBe(0);
  });

  it('a manager sees one section at a time, Company first, with the live values (D-158, 2026-11-16)', async () => {
    const { container } = renderView();
    // One section at a time: Company first.
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-labelledby'))).toEqual([
      'company-heading',
    ]);
    // The menu: each section by its address; the open one marked (and underlined in orange).
    const nav = within(screen.getByRole('navigation', { name: 'Settings sections' }));
    expect(
      nav.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]),
    ).toEqual([
      ['Company', '#company'],
      ['Stock and follow-ups', '#stock'],
      ['Employees', '#employees'],
      ['My notifications', '#notifications'],
      ['Billing and plan', '#billing'],
      ['Company status', '#status'],
    ]);
    expect(nav.getByRole('link', { current: 'page' }).textContent).toBe('Company');
    // Every section is there, in order, the others hidden.
    expect(
      screen.getAllByRole('region', { hidden: true }).map((r) => r.getAttribute('aria-labelledby')),
    ).toEqual([
      'company-heading',
      'stock-heading',
      'employees-heading',
      'notifications-heading',
      'settings-lifecycle',
    ]);
    openCard('stock');
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-labelledby'))).toEqual([
      'stock-heading',
    ]);
    expect(nav.getByRole('link', { current: 'page' }).textContent).toBe('Stock and follow-ups');
    openCard('company');
    expect(valueOf(screen.getByLabelText('Company name'))).toBe('Acme Signs');
    expect(valueOf(screen.getByLabelText('Time zone'))).toBe('America/Toronto');
    // Nothing stored: US dollar.
    expect(valueOf(screen.getByRole('combobox', { name: 'Currency' }))).toBe('USD');
    // Removed in D-070: no units, phone or address on the page.
    expect(screen.queryByRole('region', { name: 'Units' })).toBeNull();
    expect(screen.queryByLabelText(/Unit|Phone|Address|City|Country/)).toBeNull();
    expect(valueOf(screen.getByLabelText('Wait before the first follow-up'))).toBe('1');
    expect(valueOf(screen.getByLabelText('Days between follow-ups'))).toBe('1');
    expect(isChecked(stockSwitch())).toBe(false);
    expect(valueOf(screen.getByLabelText('Follow-ups per report, at most'))).toBe('5');
    await expectNoAxeViolations(container);
  });

  it('loading and load errors', () => {
    state.company = { state: 'loading' };
    const { unmount } = renderView();
    expect(screen.getByRole('status').textContent).toContain('Loading settings…');
    unmount();
    state.company = { state: 'error' };
    renderView();
    expect(screen.getByRole('alert').textContent).toContain("We couldn't load the settings.");
  });
});

describe('Currency (D-136)', () => {
  it('the ten by name, the line under it, and Save sends the code only', async () => {
    state.api.updateCompanySettings.mockResolvedValue({ version: 4, changed: true });
    renderView();
    const select = screen.getByRole('combobox', { name: 'Currency' });
    const options = within(select)
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).toHaveLength(10);
    expect(options).toContain('Canadian dollar (CAD)');
    expect(options[0]).toBe('US dollar (USD)');
    expect(descriptionOf(select)).toContain(
      "Costs already entered keep their numbers; they aren't converted.",
    );
    fireEvent.change(select, { target: { value: 'CAD' } });
    await act(async () => {
      fireEvent.click(saveIn('Company'));
      await Promise.resolve();
    });
    expect(state.api.updateCompanySettings).toHaveBeenCalledWith(C, 3, { currency: 'CAD' });
    expect(state.api.updateCompany).not.toHaveBeenCalled();
  });

  it('a stored currency is shown; choosing it again sends nothing', async () => {
    const doc = company(3);
    state.company = ready({ ...doc, settings: { ...doc.settings, currency: 'EUR' } });
    renderView();
    const select = screen.getByRole('combobox', { name: 'Currency' });
    expect(valueOf(select)).toBe('EUR');
    fireEvent.change(select, { target: { value: 'EUR' } });
    await act(async () => {
      fireEvent.click(saveIn('Company'));
      await Promise.resolve();
    });
    expect(state.api.updateCompanySettings).not.toHaveBeenCalled();
  });
});

describe('read-only company', () => {
  it('every field is disabled, no Save is offered, and the note says why', async () => {
    const { container } = renderView('manager', entitlement('read_only'));
    expect(screen.getByRole('alert').textContent).toContain('Your trial has ended');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    for (const field of [
      ...screen.getAllByRole('textbox'),
      ...screen.getAllByRole('combobox'),
      within(section('Stock and follow-ups')).getByRole('switch'),
    ]) {
      expect(isDisabled(field)).toBe(true);
    }
    // No buttons remain enabled (none are offered once Save is gone), except Deactivate: it runs
    // in a read-only company too (D-120).
    for (const button of screen.queryAllByRole('button')) {
      expect(isDisabled(button), button.textContent).toBe(
        button.textContent !== 'Deactivate company',
      );
    }
    fireEvent.submit(
      within(section('Stock and follow-ups')).getByRole('switch').closest('form') as HTMLElement,
    );
    expect(state.api.updateCompanySettings).not.toHaveBeenCalled();
    await expectNoAxeViolations(container);
  });
});

describe('turning read-only while editing', () => {
  it('an edit made before the company turned read-only is never sent', () => {
    const { rerender } = render(tree('manager', entitlement('full')));
    fireEvent.click(within(section('Stock and follow-ups')).getByRole('switch'));
    expect(isChecked(within(section('Stock and follow-ups')).getByRole('switch'))).toBe(true);
    rerender(tree('manager', entitlement('read_only')));
    expect(
      within(section('Stock and follow-ups')).queryByRole('button', { name: 'Save' }),
    ).toBeNull();
    // Submitting anyway (e.g. Enter in a field) sends nothing.
    fireEvent.submit(
      within(section('Stock and follow-ups')).getByRole('switch').closest('form') as HTMLElement,
    );
    expect(state.api.updateCompanySettings).not.toHaveBeenCalled();
  });
});

describe('saving and versions', () => {
  it('saves only the changed profile fields with the version it started from', async () => {
    state.api.updateCompany.mockResolvedValue({ version: 4, changed: true });
    const { live } = renderView();
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Acme Ltd' } });
    fireEvent.click(saveIn('Company'));
    await waitFor(() => {
      expect(within(section('Company')).getByRole('status').textContent).toContain('Saved.');
    });
    expect(state.api.updateCompany).toHaveBeenCalledExactlyOnceWith(C, 3, { name: 'Acme Ltd' });
    // The saved values stay until the live document catches up, then the section follows it.
    expect(valueOf(screen.getByLabelText('Company name'))).toBe('Acme Ltd');
    live(company(4, { name: 'Acme Ltd' }));
    live(company(5, { name: 'Acme Renamed Elsewhere' }));
    expect(valueOf(screen.getByLabelText('Company name'))).toBe('Acme Renamed Elsewhere');
  });

  it('one Save on a card saves each edited part with its own callable; Undo drops edits (D-158)', async () => {
    state.api.updateCompany.mockResolvedValue({ version: 4, changed: true });
    state.api.updateCompanySettings.mockResolvedValue({ version: 5, changed: true });
    renderView();
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Acme Ltd' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Currency' }), {
      target: { value: 'CAD' },
    });
    fireEvent.click(saveIn('Company'));
    await waitFor(() => {
      expect(within(section('Company')).getByRole('status').textContent).toBe('Saved.');
    });
    expect(state.api.updateCompany).toHaveBeenCalledExactlyOnceWith(C, 3, { name: 'Acme Ltd' });
    expect(state.api.updateCompanySettings).toHaveBeenCalledExactlyOnceWith(C, 3, {
      currency: 'CAD',
    });

    // Undo puts the live values back and turns Save off again.
    fireEvent.change(screen.getByLabelText('Days between follow-ups'), { target: { value: '3' } });
    fireEvent.click(within(section('Stock and follow-ups')).getByRole('button', { name: 'Undo' }));
    expect(valueOf(screen.getByLabelText('Days between follow-ups'))).toBe('1');
    expect(isDisabled(saveIn('Stock and follow-ups'))).toBe(true);
  });

  it('an untouched section follows the live document; an edited one keeps its edits', () => {
    const { live } = renderView();
    fireEvent.change(screen.getByLabelText('Days between follow-ups'), { target: { value: '3' } });
    live(
      company(4, {
        name: 'Other Name',
        settings: {
          ...company(4).settings,
          followUp: { minDaysBeforeFirst: 7, minDaysBetween: 7, maxPerRequest: 2 },
        },
      }),
    );
    expect(valueOf(screen.getByLabelText('Company name'))).toBe('Other Name');
    expect(valueOf(screen.getByLabelText('Days between follow-ups'))).toBe('3');
    expect(valueOf(screen.getByLabelText('Wait before the first follow-up'))).toBe('1');
  });

  it('an edited section sends its base version even after the live version moved', async () => {
    state.api.updateCompanySettings.mockRejectedValueOnce(stale());
    state.api.readCompanyFromServer.mockResolvedValue(company(4, { name: 'Elsewhere' }));
    state.api.updateCompanySettings.mockResolvedValueOnce({ version: 5, changed: true });
    const { live } = renderView();
    fireEvent.click(within(section('Stock and follow-ups')).getByRole('switch'));
    live(company(4, { name: 'Elsewhere' }));
    fireEvent.click(saveIn('Stock and follow-ups'));
    await waitFor(() => {
      expect(within(section('Stock and follow-ups')).getByRole('status').textContent).toContain(
        'Saved.',
      );
    });
    // Base version 3 first; the server's stock is unchanged, so one silent retry with 4.
    expect(state.api.updateCompanySettings.mock.calls).toEqual([
      [C, 3, { allowNegativeStock: true }],
      [C, 4, { allowNegativeStock: true }],
    ]);
    expect(screen.queryByText(/Another manager changed this/)).toBeNull();
  });

  it("a conflict when the section's own fields changed: shows both versions, then either choice", async () => {
    state.api.updateCompany.mockRejectedValueOnce(stale());
    state.api.readCompanyFromServer.mockResolvedValue(company(4, { name: 'Their Name' }));
    const { live } = renderView();
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'My Name' } });
    fireEvent.click(saveIn('Company'));
    const heading = await screen.findByRole('heading', {
      name: 'Another manager changed this while you were editing.',
    });
    // Focus moves in an effect after the render that made it appear.
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
    const profile = section('Company');
    expect(within(profile).getByText('Name: Their Name')).toBeTruthy();
    expect(within(profile).getByText('Name: My Name')).toBeTruthy();
    expect(isDisabled(screen.getByLabelText('Company name'))).toBe(true);
    expect(state.api.updateCompany).toHaveBeenCalledOnce();

    // Save mine anyway: from their version, sending only what still differs.
    state.api.updateCompany.mockResolvedValueOnce({ version: 5, changed: true });
    fireEvent.click(within(profile).getByRole('button', { name: 'Save mine anyway' }));
    await waitFor(() => {
      expect(within(profile).getByRole('status').textContent).toContain('Saved.');
    });
    expect(state.api.updateCompany).toHaveBeenLastCalledWith(C, 4, { name: 'My Name' });
    live(company(5, { name: 'My Name' }));
    expect(valueOf(screen.getByLabelText('Company name'))).toBe('My Name');
  });

  it('"Use their version" drops the edits and shows the live values', async () => {
    state.api.updateCompany.mockRejectedValueOnce(stale());
    state.api.readCompanyFromServer.mockResolvedValue(company(4, { name: 'Their Name' }));
    const { live } = renderView();
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'My Name' } });
    fireEvent.click(saveIn('Company'));
    await screen.findByRole('button', { name: 'Use their version' });
    live(company(4, { name: 'Their Name' }));
    fireEvent.click(screen.getByRole('button', { name: 'Use their version' }));
    expect(valueOf(screen.getByLabelText('Company name'))).toBe('Their Name');
    expect(isDisabled(screen.getByLabelText('Company name'))).toBe(false);
    expect(state.api.updateCompany).toHaveBeenCalledOnce();
  });

  it('Save is off until something is edited; an edit put back says there is nothing to save', async () => {
    renderView();
    expect(isDisabled(saveIn('Stock and follow-ups'))).toBe(true);
    expect(within(section('Stock and follow-ups')).getByRole('status').textContent).toBe(
      'All saved',
    );
    const toggle = stockSwitch();
    fireEvent.click(toggle);
    expect(within(section('Stock and follow-ups')).getByRole('status').textContent).toBe(
      'Unsaved changes',
    );
    fireEvent.click(toggle);
    fireEvent.click(saveIn('Stock and follow-ups'));
    await waitFor(() => {
      expect(within(section('Stock and follow-ups')).getByRole('status').textContent).toContain(
        'No changes to save.',
      );
    });
    expect(state.api.updateCompanySettings).not.toHaveBeenCalled();
  });

  // A card's status line speaks for the save just made (D-158 fix): never an earlier part's
  // "Saved." while this one runs or waits for a choice.
  const status = () => within(section('Stock and follow-ups')).getByRole('status').textContent;
  const saveStockFirst = async () => {
    state.api.updateCompanySettings.mockResolvedValueOnce({ version: 4, changed: true });
    const result = renderView();
    fireEvent.click(stockSwitch());
    fireEvent.click(saveIn('Stock and follow-ups'));
    await waitFor(() => {
      expect(status()).toBe('Saved.');
    });
    result.live(company(4, { settings: { ...company(4).settings, allowNegativeStock: true } }));
    fireEvent.change(screen.getByLabelText('Days between follow-ups'), { target: { value: '2' } });
    expect(status()).toBe('Unsaved changes');
    return result;
  };

  it('while another part saves, the line says Saving…, not the earlier Saved.', async () => {
    await saveStockFirst();
    let finish: (value: unknown) => void = () => undefined;
    state.api.updateCompanySettings.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    fireEvent.click(saveIn('Stock and follow-ups'));
    expect(status()).toBe('Saving…');
    await act(async () => {
      finish({ version: 5, changed: true });
      await Promise.resolve();
    });
    expect(status()).toBe('Saved.');
  });

  it('a conflict in one part: the line says neither Saved. nor All saved', async () => {
    await saveStockFirst();
    state.api.updateCompanySettings.mockRejectedValueOnce(stale());
    state.api.readCompanyFromServer.mockResolvedValue(
      company(5, {
        settings: {
          ...company(5).settings,
          allowNegativeStock: true,
          followUp: { minDaysBeforeFirst: 1, minDaysBetween: 7, maxPerRequest: 5 },
        },
      }),
    );
    fireEvent.click(saveIn('Stock and follow-ups'));
    await screen.findByRole('heading', {
      name: 'Another manager changed this while you were editing.',
    });
    expect(status()).not.toMatch(/Saved\.|All saved/);
  });

  it('a second click while saving is ignored', async () => {
    let finish: (value: unknown) => void = () => undefined;
    state.api.updateCompanySettings.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    renderView();
    fireEvent.click(within(section('Stock and follow-ups')).getByRole('switch'));
    const form = within(section('Stock and follow-ups'))
      .getByRole('switch')
      .closest('form') as HTMLElement;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(
      isDisabled(within(section('Stock and follow-ups')).getByRole('button', { name: 'Saving…' })),
    ).toBe(true);
    await act(async () => {
      finish({ version: 4, changed: true });
      await Promise.resolve();
    });
    expect(state.api.updateCompanySettings).toHaveBeenCalledOnce();
  });

  it.each([
    ['ENTITLEMENT_READ_ONLY', 'Changes are turned off for this company right now.', true],
    ['PERMISSION_DENIED', 'You no longer have permission to do this.', false],
    ['RATE_LIMITED', 'Too many attempts. Wait a minute and try again.', false],
    ['INTERNAL', "That didn't work. Check your connection and try again.", false],
  ])('%s: a message (never the code), focused', async (code, message, refreshes) => {
    state.api.updateCompanySettings.mockRejectedValue(new Error(`${code} [400]`));
    renderView();
    fireEvent.click(within(section('Stock and follow-ups')).getByRole('switch'));
    fireEvent.click(saveIn('Stock and follow-ups'));
    const alert = await within(section('Stock and follow-ups')).findByRole('alert');
    expect(alert.textContent).toContain(message);
    expect(alert.textContent).not.toContain(code);
    // Focus moves in an effect after the render that made it appear.
    await waitFor(() => {
      expect(document.activeElement).toBe(alert);
    });
    expect(state.refresh).toHaveBeenCalledTimes(refreshes ? 1 : 0);
    expect(state.api.readCompanyFromServer).not.toHaveBeenCalled();
  });
});

describe('stock and follow-up timing', () => {
  it('the switch sends allowNegativeStock', async () => {
    state.api.updateCompanySettings.mockResolvedValue({ version: 4, changed: true });
    renderView();
    const toggle = stockSwitch();
    fireEvent.click(toggle);
    expect(isChecked(toggle)).toBe(true);
    fireEvent.click(saveIn('Stock and follow-ups'));
    await waitFor(() => {
      expect(state.api.updateCompanySettings).toHaveBeenCalledExactlyOnceWith(C, 3, {
        allowNegativeStock: true,
      });
    });
  });

  it('an out-of-range number is refused with its range; a valid one is sent', async () => {
    state.api.updateCompanySettings.mockResolvedValue({ version: 4, changed: true });
    renderView();
    const first = screen.getByLabelText('Wait before the first follow-up');
    expect(descriptionOf(first)).toMatch(/1 to 30 days\./);
    fireEvent.change(first, { target: { value: '31' } });
    fireEvent.click(saveIn('Stock and follow-ups'));
    expect(descriptionOf(first)).toMatch(/Enter a whole number from 1 to 30\./);
    expect(document.activeElement).toBe(first);
    expect(state.api.updateCompanySettings).not.toHaveBeenCalled();
    fireEvent.change(first, { target: { value: '2' } });
    fireEvent.click(saveIn('Stock and follow-ups'));
    await waitFor(() => {
      expect(state.api.updateCompanySettings).toHaveBeenCalledExactlyOnceWith(C, 3, {
        followUp: { minDaysBeforeFirst: 2, minDaysBetween: 1, maxPerRequest: 5 },
      });
    });
  });

  it('leaving a field for a button (Save) does not show its error yet, so the click lands', () => {
    renderView();
    const between = screen.getByLabelText('Days between follow-ups');
    fireEvent.change(between, { target: { value: '0' } });
    fireEvent.blur(between, { relatedTarget: saveIn('Stock and follow-ups') });
    expect(between.getAttribute('aria-invalid')).toBeNull();
    fireEvent.blur(between, {
      relatedTarget: screen.getByLabelText('Wait before the first follow-up'),
    });
    expect(between.getAttribute('aria-invalid')).toBe('true');
  });
});

describe('company profile fields', () => {
  it('the time zone is a native select of zones, including the current one', () => {
    renderView();
    const select = screen.getByLabelText('Time zone');
    expect(select.tagName).toBe('SELECT');
    expect(within(select).getByRole('option', { name: 'America/Toronto' })).toBeTruthy();
    expect(within(select).getAllByRole('option').length).toBeGreaterThan(100);
  });
});

describe('nothing sensitive is logged', () => {
  it('no console output across a conflict and a save', async () => {
    state.api.updateCompany.mockRejectedValueOnce(stale());
    state.api.readCompanyFromServer.mockResolvedValue(company(4, { name: 'Their Name' }));
    renderView();
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'My Name' } });
    fireEvent.click(saveIn('Company'));
    await screen.findByRole('button', { name: 'Save mine anyway' });
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});

describe('deactivating the company (D-120)', () => {
  const deactivated: EntitlementState = {
    state: 'ready',
    value: {
      accessMode: 'read_only',
      readOnlyReason: 'deactivated',
      subscriptionStatus: 'trialing',
      trialEndsAt: Date.now(),
      showTrialBanner: false,
    },
  };

  beforeEach(() => {
    lifecycle.deactivate.mockReset();
    lifecycle.reactivate.mockReset();
  });

  it('a plain confirm dialog naming the company; confirmed: the callable, then a re-read', async () => {
    const { container } = renderView();
    const card = section('Company status');
    fireEvent.click(within(card).getByRole('button', { name: 'Deactivate company' }));
    const dialog = screen.getByRole('dialog', { name: 'Deactivate Acme Signs?' });
    expect(dialog.textContent).toContain(
      'Everyone loses the ability to make changes, and it leaves the company list. Nothing is deleted. Any manager can reactivate it from “Show deactivated companies”.',
    );
    // No typed name.
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    // Nothing happens until it is confirmed.
    expect(lifecycle.deactivate).not.toHaveBeenCalled();
    await expectNoAxeViolations(container);
    lifecycle.deactivate.mockResolvedValue({ status: 'deactivated', changed: true });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Deactivate' }));
      await Promise.resolve();
    });
    expect(lifecycle.deactivate).toHaveBeenCalledWith(C);
    expect(state.refresh).toHaveBeenCalled();
    await screen.findByText('Acme Signs is deactivated.');
  });

  it('the wording: "deactivated" while deactivated, "trial ended" once reactivated after the trial', () => {
    const { rerender } = render(tree('manager', deactivated));
    expect(screen.getByRole('alert').textContent).toBe(
      'This company is deactivated, so changes are turned off. You can still view the settings.',
    );
    expect(section('Company status')).toBeTruthy();
    // Reactivated after its trial ended: read-only for the trial now.
    rerender(tree('manager', entitlement('read_only')));
    expect(screen.getByRole('alert').textContent).toBe(
      'Your trial has ended, so changes are turned off. You can still view the settings.',
    );
  });

  it('deactivated: Reactivate; a suspension is said in words', async () => {
    render(tree('manager', deactivated));
    openCard('status');
    lifecycle.reactivate.mockRejectedValueOnce(new Error('ENTITLEMENT_BLOCKED [400]'));
    fireEvent.click(screen.getByRole('button', { name: 'Reactivate' }));
    await screen.findByText(
      'Pilotbin has suspended this company, so it can’t be deactivated or reactivated now. Contact support.',
    );
    lifecycle.reactivate.mockResolvedValueOnce({ status: 'active', changed: true });
    fireEvent.click(screen.getByRole('button', { name: 'Reactivate' }));
    await screen.findByText('Acme Signs is active again.');
    expect(state.refresh).toHaveBeenCalled();
  });
});

describe('Premium: create a company from Settings (D-200)', () => {
  const DAY = 86_400_000;
  const stamp = (ms: number) => ({ toMillis: () => ms, seconds: ms / 1000, nanoseconds: 0 });
  const premiumEntitlement = (planId: string): EntitlementState => ({
    state: 'ready',
    value: {
      ...(entitlement('full') as { value: GetEntitlementResult }).value,
      subscriptionStatus: 'active',
      plan: {
        planId,
        limits: {
          maxItems: 2000,
          maxMembers: 15,
          maxImportRows: 1,
          maxImportFileMb: 1,
          maxStorageMb: 1,
          maxCustomFields: 1,
        },
        usage: { activeMembers: 1, pendingInvites: 0 },
      },
    },
  });
  const sub = (over: Record<string, unknown> = {}) => ({
    state: 'ready',
    subscription: {
      status: 'active',
      trialStartedAt: stamp(0),
      trialEndsAt: stamp(0),
      planId: 'premium',
      planInterval: 'year',
      currentPeriodEnd: stamp(Date.now() + 100 * DAY),
      cancelAtPeriodEnd: false,
      provider: 'stripe',
      updatedAt: stamp(0),
      version: 1,
      ...over,
    },
  });
  const link = () => within(section('Company')).queryByRole('link', { name: 'Create a company' });

  beforeEach(() => {
    state.company = ready(company(3));
    premiumSub.value = sub();
    premiumSub.enabled = false;
  });

  it('beside Save while Premium has a free place; it opens the create form', () => {
    renderView('manager', premiumEntitlement('premium'));
    expect(premiumSub.enabled).toBe(true);
    expect(link()?.getAttribute('href')).toBe('/companies/?create=1');
    expect(saveIn('Company')).toBeTruthy();
    premiumSub.value = sub({
      covers: [{ companyId: 'b'.repeat(32), companyName: 'Harbor North' }],
    });
    cleanup();
    renderView('manager', premiumEntitlement('premium'));
    expect(link()).not.toBeNull();
  });

  it('not when Premium is full, ended, or this company is itself included', () => {
    for (const over of [
      {
        covers: [
          { companyId: 'b'.repeat(32), companyName: 'Harbor North' },
          { companyId: 'c'.repeat(32), companyName: 'Harbor West' },
        ],
      },
      { status: 'canceled' },
      { status: 'past_due', graceEndsAt: stamp(Date.now() - 1000) },
      { provider: 'none', coveredBy: { companyId: 'f'.repeat(32), companyName: 'Harbor Print' } },
    ]) {
      premiumSub.value = sub(over);
      renderView('manager', premiumEntitlement('premium'));
      expect(link(), JSON.stringify(over)).toBeNull();
      cleanup();
    }
  });

  it('other plans: no button', () => {
    renderView('manager', premiumEntitlement('ultra'));
    expect(link()).toBeNull();
  });
});

describe('one section at a time, and unsaved edits (owner, 2026-11-16)', () => {
  beforeEach(() => {
    state.company = ready(company(3));
    billingPlans.mockClear();
  });

  const nav = () => within(screen.getByRole('navigation', { name: 'Settings sections' }));

  it('an edit is kept across sections, and its section is marked until it is saved or undone', () => {
    renderView();
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Maple' } });
    expect(nav().getByRole('link', { name: 'Company, unsaved changes' })).toBeTruthy();
    openCard('stock');
    openCard('company');
    expect(valueOf(screen.getByLabelText('Company name'))).toBe('Maple');
    fireEvent.click(within(section('Company')).getByRole('button', { name: 'Undo' }));
    expect(nav().getByRole('link', { name: 'Company' })).toBeTruthy();
  });

  it('leaving Settings with unsaved edits asks first; moving between sections never does', () => {
    renderView();
    const away = document.createElement('a');
    away.href = '/c/items/';
    away.textContent = 'Items';
    document.body.append(away);
    const confirm = vi.spyOn(window, 'confirm');
    const click = (link: HTMLElement) => !fireEvent.click(link);

    // Nothing unsaved: no question.
    confirm.mockReturnValue(false);
    expect(click(away)).toBe(false);
    expect(confirm).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Maple' } });
    // Another section: no question.
    expect(click(nav().getByRole('link', { name: 'Stock and follow-ups' }))).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    // Another page: asked; "Cancel" stays.
    expect(click(away)).toBe(true);
    expect(confirm).toHaveBeenCalledWith(
      'You have unsaved changes in Settings. Leave without saving them?',
    );
    // "OK" leaves.
    confirm.mockReturnValue(true);
    expect(click(away)).toBe(false);
    confirm.mockRestore();
    away.remove();
  });

  it('Billing and plan loads only once it is opened', () => {
    renderView();
    expect(billingPlans).not.toHaveBeenCalled();
    openCard('billing');
    expect(billingPlans).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('region', { name: 'Billing and plan' })).toBeTruthy();
    openCard('company');
    openCard('billing');
    expect(billingPlans).toHaveBeenCalledTimes(1);
  });

  it('an old jump link (#settings-stock) still opens its section', () => {
    window.history.replaceState(null, '', '#settings-stock');
    renderView();
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-labelledby'))).toEqual([
      'stock-heading',
    ]);
  });
});
