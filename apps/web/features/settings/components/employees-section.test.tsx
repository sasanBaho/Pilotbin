import { EMPLOYEE_SWITCH_DEFAULTS, type EmployeeSwitches } from '@pilotbin/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const api = vi.hoisted(() => ({ updateCompanySettings: vi.fn() }));
vi.mock('../api/settings-client', () => api);

import {
  EMPLOYEE_SWITCH_TEXT,
  EMPLOYEES_FIXED_LINES,
  EmployeesSection,
  LEVELS_APPLY_NOTE,
} from './employees-section';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

function renderSection(values: EmployeeSwitches = EMPLOYEE_SWITCH_DEFAULTS, canWrite = true) {
  return render(
    <EmployeesSection
      companyId={C}
      canWrite={canWrite}
      live={{ version: 4, values }}
      readServer={vi.fn(() => Promise.resolve({ version: 4, values }))}
      onEntitlementChange={vi.fn()}
    />,
  );
}

const region = () => screen.getByRole('region', { name: 'What employees can do' });
const toggle = (label: string) => within(region()).getByRole('switch', { name: label });
const checked = (label: string) => (toggle(label) as HTMLInputElement).checked;
const descriptionOf = (element: HTMLElement) =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');

beforeEach(() => {
  api.updateCompanySettings.mockReset();
});

describe('Settings → What employees can do (D-135)', () => {
  it('nothing stored shows the defaults: only Edit item details off', async () => {
    const { container } = renderSection();
    expect(checked('Add items')).toBe(true);
    expect(checked('Edit item details')).toBe(false);
    expect(checked('Set the minimum')).toBe(true);
    expect(checked('Add custom fields')).toBe(true);
    expect(checked('Receive deliveries')).toBe(true);
    // D-136: the sixth, last, off by default.
    expect(checked('See item costs')).toBe(false);
    const labels = within(region())
      .getAllByRole('switch')
      .map((s) => s.getAttribute('aria-label') ?? s.closest('label')?.textContent ?? '');
    expect(labels.at(-1)).toContain('See item costs');
    await expectNoAxeViolations(container);
  });

  it('each switch has its one-line description; the two fixed lines are there', () => {
    renderSection();
    for (const { label, description } of Object.values(EMPLOYEE_SWITCH_TEXT)) {
      expect(descriptionOf(toggle(label))).toContain(description);
    }
    for (const line of EMPLOYEES_FIXED_LINES) {
      expect(within(region()).getByText(line)).toBeTruthy();
    }
  });

  it('plain words: never "permission", "capability" or "role"', () => {
    renderSection();
    expect(region().textContent).not.toMatch(/permission|capabilit|\brole/i);
  });

  it('"Set the minimum" says when it applies while adding and editing are both off, and keeps its value', () => {
    renderSection({ ...EMPLOYEE_SWITCH_DEFAULTS, editItems: false });
    expect(descriptionOf(toggle('Set the minimum'))).not.toContain(LEVELS_APPLY_NOTE);
    fireEvent.click(toggle('Add items'));
    expect(descriptionOf(toggle('Set the minimum'))).toContain(LEVELS_APPLY_NOTE);
    expect(checked('Set the minimum')).toBe(true);
    fireEvent.click(toggle('Edit item details'));
    expect(descriptionOf(toggle('Set the minimum'))).not.toContain(LEVELS_APPLY_NOTE);
  });

  it('Save sends all six with the base version (D-136 A3)', async () => {
    api.updateCompanySettings.mockResolvedValue({ version: 5, changed: true });
    renderSection();
    fireEvent.click(toggle('Edit item details'));
    fireEvent.click(toggle('Receive deliveries'));
    await act(async () => {
      fireEvent.click(within(region()).getByRole('button', { name: 'Save' }));
      await Promise.resolve();
    });
    expect(api.updateCompanySettings).toHaveBeenCalledWith(C, 4, {
      employees: {
        addItems: true,
        editItems: true,
        setStockLevels: true,
        addCustomFields: true,
        receiveDeliveries: false,
        seeItemCosts: false,
      },
    });
  });

  it('"See item costs" on: saved with the other five, and its line says what it shows', async () => {
    api.updateCompanySettings.mockResolvedValue({ version: 5, changed: true });
    renderSection();
    expect(descriptionOf(toggle('See item costs'))).toContain(
      "See each item's unit cost on its page. Only managers can enter or change costs.",
    );
    fireEvent.click(toggle('See item costs'));
    await act(async () => {
      fireEvent.click(within(region()).getByRole('button', { name: 'Save' }));
      await Promise.resolve();
    });
    expect(api.updateCompanySettings).toHaveBeenCalledWith(C, 4, {
      employees: { ...EMPLOYEE_SWITCH_DEFAULTS, seeItemCosts: true },
    });
  });

  it('read-only company: "See item costs" is off and can\'t be changed, like the others', () => {
    renderSection({ ...EMPLOYEE_SWITCH_DEFAULTS }, false);
    expect(checked('See item costs')).toBe(false);
    expect((toggle('See item costs') as HTMLInputElement).disabled).toBe(true);
  });

  it('nothing changed: no call', async () => {
    renderSection();
    await act(async () => {
      fireEvent.click(within(region()).getByRole('button', { name: 'Save' }));
      await Promise.resolve();
    });
    expect(api.updateCompanySettings).not.toHaveBeenCalled();
  });

  it('read-only: every switch off and no Save', () => {
    renderSection(EMPLOYEE_SWITCH_DEFAULTS, false);
    for (const { label } of Object.values(EMPLOYEE_SWITCH_TEXT)) {
      expect((toggle(label) as HTMLInputElement).matches(':disabled'), label).toBe(true);
    }
    expect(within(region()).queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
