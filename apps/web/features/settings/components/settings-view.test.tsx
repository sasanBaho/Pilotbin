import type { CompanyDoc, GetEntitlementResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
      followUp: { minHoursBeforeFirst: 24, minHoursBetween: 24, maxPerRequest: 5 },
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

import { SettingsView } from './settings-view';

const ready = (doc: CompanyDoc) => ({
  state: 'ready',
  company: { version: doc.version, values: sectionValues(doc) },
});
const entitlement = (accessMode: 'full' | 'read_only'): EntitlementState => ({
  state: 'ready',
  value: {
    accessMode,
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

const section = (name: string) => screen.getByRole('region', { name });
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

  it('a manager sees the four sections with the live values', async () => {
    const { container } = renderView();
    for (const name of ['Company profile', 'Units', 'Stock', 'Follow-up timing']) {
      expect(section(name)).toBeTruthy();
    }
    expect(valueOf(screen.getByLabelText('Company name'))).toBe('Acme Signs');
    expect(valueOf(screen.getByLabelText('Time zone'))).toBe('America/Toronto');
    expect(valueOf(screen.getByLabelText('Unit 2'))).toBe('box');
    expect(isChecked(screen.getByRole('switch', { name: 'Allow stock to go below zero' }))).toBe(
      false,
    );
    expect(valueOf(screen.getByLabelText('Follow-ups per request, at most'))).toBe('5');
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

describe('read-only company', () => {
  it('every field is disabled, no Save is offered, and the note says why', async () => {
    const { container } = renderView('manager', entitlement('read_only'));
    expect(screen.getByRole('alert').textContent).toContain('Your trial has ended');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    for (const field of [
      ...screen.getAllByRole('textbox'),
      ...screen.getAllByRole('combobox'),
      screen.getByRole('switch'),
    ]) {
      expect(isDisabled(field)).toBe(true);
    }
    for (const button of screen.getAllByRole('button')) expect(isDisabled(button)).toBe(true);
    fireEvent.submit(within(section('Stock')).getByRole('switch').closest('form') as HTMLElement);
    expect(state.api.updateCompanySettings).not.toHaveBeenCalled();
    await expectNoAxeViolations(container);
  });
});

describe('turning read-only while editing', () => {
  it('an edit made before the company turned read-only is never sent', () => {
    const { rerender } = render(tree('manager', entitlement('full')));
    fireEvent.click(screen.getByRole('switch'));
    expect(isChecked(screen.getByRole('switch'))).toBe(true);
    rerender(tree('manager', entitlement('read_only')));
    expect(within(section('Stock')).queryByRole('button', { name: 'Save' })).toBeNull();
    // Submitting anyway (e.g. Enter in a field) sends nothing.
    fireEvent.submit(screen.getByRole('switch').closest('form') as HTMLElement);
    expect(state.api.updateCompanySettings).not.toHaveBeenCalled();
  });
});

describe('saving and versions', () => {
  it('saves only the changed profile fields with the version it started from', async () => {
    state.api.updateCompany.mockResolvedValue({ version: 4, changed: true });
    const { live } = renderView();
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Acme Ltd' } });
    fireEvent.click(saveIn('Company profile'));
    await waitFor(() => {
      expect(within(section('Company profile')).getByRole('status').textContent).toContain(
        'Saved.',
      );
    });
    expect(state.api.updateCompany).toHaveBeenCalledExactlyOnceWith(C, 3, { name: 'Acme Ltd' });
    // The saved values stay until the live document catches up, then the section follows it.
    expect(valueOf(screen.getByLabelText('Company name'))).toBe('Acme Ltd');
    live(company(4, { name: 'Acme Ltd' }));
    live(company(5, { name: 'Acme Renamed Elsewhere' }));
    expect(valueOf(screen.getByLabelText('Company name'))).toBe('Acme Renamed Elsewhere');
  });

  it('an untouched section follows the live document; an edited one keeps its edits', () => {
    const { live } = renderView();
    fireEvent.change(screen.getByLabelText('Unit 1'), { target: { value: 'piece' } });
    live(
      company(4, {
        name: 'Other Name',
        settings: { ...company(4).settings, units: [{ label: 'kg', precision: 3 }] },
      }),
    );
    expect(valueOf(screen.getByLabelText('Company name'))).toBe('Other Name');
    expect(valueOf(screen.getByLabelText('Unit 1'))).toBe('piece');
    expect(valueOf(screen.getByLabelText('Unit 2'))).toBe('box');
  });

  it('an edited section sends its base version even after the live version moved', async () => {
    state.api.updateCompanySettings.mockRejectedValueOnce(stale());
    state.api.readCompanyFromServer.mockResolvedValue(company(4, { name: 'Elsewhere' }));
    state.api.updateCompanySettings.mockResolvedValueOnce({ version: 5, changed: true });
    const { live } = renderView();
    fireEvent.click(screen.getByRole('switch'));
    live(company(4, { name: 'Elsewhere' }));
    fireEvent.click(saveIn('Stock'));
    await waitFor(() => {
      expect(within(section('Stock')).getByRole('status').textContent).toContain('Saved.');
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
    fireEvent.click(saveIn('Company profile'));
    const heading = await screen.findByRole('heading', {
      name: 'Another manager changed this while you were editing.',
    });
    expect(document.activeElement).toBe(heading);
    const profile = section('Company profile');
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
    fireEvent.click(saveIn('Company profile'));
    await screen.findByRole('button', { name: 'Use their version' });
    live(company(4, { name: 'Their Name' }));
    fireEvent.click(screen.getByRole('button', { name: 'Use their version' }));
    expect(valueOf(screen.getByLabelText('Company name'))).toBe('Their Name');
    expect(isDisabled(screen.getByLabelText('Company name'))).toBe(false);
    expect(state.api.updateCompany).toHaveBeenCalledOnce();
  });

  it('saving without changes says so and calls nothing', async () => {
    renderView();
    fireEvent.click(saveIn('Follow-up timing'));
    await waitFor(() => {
      expect(within(section('Follow-up timing')).getByRole('status').textContent).toContain(
        'No changes to save.',
      );
    });
    expect(state.api.updateCompanySettings).not.toHaveBeenCalled();
  });

  it('a second click while saving is ignored', async () => {
    let finish: (value: unknown) => void = () => undefined;
    state.api.updateCompanySettings.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    renderView();
    fireEvent.click(screen.getByRole('switch'));
    const form = screen.getByRole('switch').closest('form') as HTMLElement;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(isDisabled(within(section('Stock')).getByRole('button', { name: 'Saving…' }))).toBe(
      true,
    );
    await act(async () => {
      finish({ version: 4, changed: true });
      await Promise.resolve();
    });
    expect(state.api.updateCompanySettings).toHaveBeenCalledOnce();
  });

  it.each([
    ['ENTITLEMENT_READ_ONLY', 'Your trial has ended, so changes are turned off.', true],
    ['PERMISSION_DENIED', 'You no longer have permission to do this.', false],
    ['RATE_LIMITED', 'Too many attempts. Wait a minute and try again.', false],
    ['INTERNAL', "That didn't work. Check your connection and try again.", false],
  ])('%s: a message (never the code), focused', async (code, message, refreshes) => {
    state.api.updateCompanySettings.mockRejectedValue(new Error(`${code} [400]`));
    renderView();
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(saveIn('Stock'));
    const alert = await within(section('Stock')).findByRole('alert');
    expect(alert.textContent).toContain(message);
    expect(alert.textContent).not.toContain(code);
    expect(document.activeElement).toBe(alert);
    expect(state.refresh).toHaveBeenCalledTimes(refreshes ? 1 : 0);
    expect(state.api.readCompanyFromServer).not.toHaveBeenCalled();
  });
});

describe('units', () => {
  it('Add unit puts a focused row at the end; precision and label are sent', async () => {
    state.api.updateCompanySettings.mockResolvedValue({ version: 4, changed: true });
    renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Add unit' }));
    const added = screen.getByLabelText('Unit 3');
    expect(document.activeElement).toBe(added);
    fireEvent.change(added, { target: { value: ' sq  ft ' } });
    fireEvent.change(screen.getByLabelText('Decimal places for unit 3'), {
      target: { value: '2' },
    });
    fireEvent.click(saveIn('Units'));
    await waitFor(() => {
      expect(state.api.updateCompanySettings).toHaveBeenCalledExactlyOnceWith(C, 3, {
        units: [
          { label: 'each', precision: 0 },
          { label: 'box', precision: 0 },
          { label: 'sq ft', precision: 2 },
        ],
      });
    });
  });

  it('a formula-like label is refused in the browser: error on blur and on Save, focused, nothing sent', () => {
    renderView();
    const unit = screen.getByLabelText('Unit 2');
    fireEvent.change(unit, { target: { value: '=HYPERLINK("x")' } });
    fireEvent.blur(unit);
    expect(unit.getAttribute('aria-invalid')).toBe('true');
    expect(descriptionOf(unit)).toMatch(/A unit cannot start with =, \+, - or @\./);
    fireEvent.click(saveIn('Units'));
    expect(document.activeElement).toBe(unit);
    expect(state.api.updateCompanySettings).not.toHaveBeenCalled();
  });

  it('leaving a label for a button (Add unit) does not show the error yet, so the click lands', () => {
    renderView();
    const unit = screen.getByLabelText('Unit 2');
    fireEvent.change(unit, { target: { value: '=1' } });
    fireEvent.blur(unit, { relatedTarget: screen.getByRole('button', { name: 'Add unit' }) });
    expect(unit.getAttribute('aria-invalid')).toBeNull();
    fireEvent.blur(unit, { relatedTarget: screen.getByLabelText('Unit 1') });
    expect(unit.getAttribute('aria-invalid')).toBe('true');
  });

  it('a duplicate ignoring case is marked on its row; nothing sent', () => {
    renderView();
    fireEvent.change(screen.getByLabelText('Unit 2'), { target: { value: 'EACH' } });
    fireEvent.click(saveIn('Units'));
    expect(descriptionOf(screen.getByLabelText('Unit 2'))).toMatch(
      /This unit is already in the list\./,
    );
    expect(state.api.updateCompanySettings).not.toHaveBeenCalled();
  });

  it('Remove takes the row out and moves focus; the last unit cannot be removed', () => {
    renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Remove unit 1 (each)' }));
    expect(screen.queryByDisplayValue('each')).toBeNull();
    const remaining = screen.getByLabelText('Unit 1');
    expect(valueOf(remaining)).toBe('box');
    expect(document.activeElement).toBe(remaining);
    expect(isDisabled(screen.getByRole('button', { name: 'Remove unit 1 (box)' }))).toBe(true);
  });
});

describe('stock and follow-up timing', () => {
  it('the switch sends allowNegativeStock', async () => {
    state.api.updateCompanySettings.mockResolvedValue({ version: 4, changed: true });
    renderView();
    const toggle = screen.getByRole('switch', { name: 'Allow stock to go below zero' });
    fireEvent.click(toggle);
    expect(isChecked(toggle)).toBe(true);
    fireEvent.click(saveIn('Stock'));
    await waitFor(() => {
      expect(state.api.updateCompanySettings).toHaveBeenCalledExactlyOnceWith(C, 3, {
        allowNegativeStock: true,
      });
    });
  });

  it('an out-of-range number is refused with its range; a valid one is sent', async () => {
    state.api.updateCompanySettings.mockResolvedValue({ version: 4, changed: true });
    renderView();
    const first = screen.getByLabelText('Hours before the first follow-up');
    fireEvent.change(first, { target: { value: '0' } });
    fireEvent.click(saveIn('Follow-up timing'));
    expect(descriptionOf(first)).toMatch(/Enter a whole number from 1 to 720\./);
    expect(document.activeElement).toBe(first);
    expect(state.api.updateCompanySettings).not.toHaveBeenCalled();
    fireEvent.change(first, { target: { value: '48' } });
    fireEvent.click(saveIn('Follow-up timing'));
    await waitFor(() => {
      expect(state.api.updateCompanySettings).toHaveBeenCalledExactlyOnceWith(C, 3, {
        followUp: { minHoursBeforeFirst: 48, minHoursBetween: 24, maxPerRequest: 5 },
      });
    });
  });
});

describe('company profile fields', () => {
  it('clearing the phone and the address sends null for each', async () => {
    state.company = ready(
      company(3, {
        phone: '416 555 0100',
        address: { line1: '1 Main St', city: 'Toronto', country: 'CA' },
      }),
    );
    state.api.updateCompany.mockResolvedValue({ version: 4, changed: true });
    renderView();
    fireEvent.change(screen.getByLabelText('Phone (optional)'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear address' }));
    expect(valueOf(screen.getByLabelText('Address line 1'))).toBe('');
    fireEvent.click(saveIn('Company profile'));
    await waitFor(() => {
      expect(state.api.updateCompany).toHaveBeenCalledExactlyOnceWith(C, 3, {
        phone: null,
        address: null,
      });
    });
  });

  it('the time zone is a native select of zones, including the current one', () => {
    renderView();
    const select = screen.getByLabelText('Time zone');
    expect(select.tagName).toBe('SELECT');
    expect(within(select).getByRole('option', { name: 'America/Toronto' })).toBeTruthy();
    expect(within(select).getAllByRole('option').length).toBeGreaterThan(100);
  });

  it('a partial address names the missing fields', () => {
    renderView();
    fireEvent.change(screen.getByLabelText('Address line 1'), { target: { value: '1 Main St' } });
    fireEvent.click(saveIn('Company profile'));
    expect(descriptionOf(screen.getByLabelText('City'))).toMatch(/Required\./);
    expect(descriptionOf(screen.getByLabelText('Country'))).toMatch(/Required\./);
    expect(state.api.updateCompany).not.toHaveBeenCalled();
  });
});

describe('nothing sensitive is logged', () => {
  it('no console output across a conflict and a save', async () => {
    state.api.updateCompany.mockRejectedValueOnce(stale());
    state.api.readCompanyFromServer.mockResolvedValue(company(4, { name: 'Their Name' }));
    renderView();
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'My Name' } });
    fireEvent.click(saveIn('Company profile'));
    await screen.findByRole('button', { name: 'Save mine anyway' });
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});
