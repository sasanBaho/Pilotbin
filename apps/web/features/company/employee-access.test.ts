import { CAPABILITIES, EMPLOYEE_SWITCH_DEFAULTS, isSwitchableCapability } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import { canDo, switchesKnown } from './employee-access';

/** D-138: before the company's switches load, an employee gets no switchable action. */
describe('canDo while the switches load (D-138)', () => {
  it('an employee: every switchable action off, every other one as the role says', () => {
    for (const capability of CAPABILITIES) {
      const expected = isSwitchableCapability(capability)
        ? false
        : canDo('employee', capability, EMPLOYEE_SWITCH_DEFAULTS);
      expect(canDo('employee', capability, undefined), capability).toBe(expected);
    }
  });

  it('a manager never waits: everything at once', () => {
    for (const capability of CAPABILITIES) {
      expect(canDo('manager', capability, undefined), capability).toBe(true);
    }
  });

  it('once loaded, the switches decide', () => {
    expect(canDo('employee', 'create_items', EMPLOYEE_SWITCH_DEFAULTS)).toBe(true);
    expect(canDo('employee', 'edit_item_details', EMPLOYEE_SWITCH_DEFAULTS)).toBe(false);
    expect(
      canDo('employee', 'edit_item_details', { ...EMPLOYEE_SWITCH_DEFAULTS, editItems: true }),
    ).toBe(true);
  });

  it('switchesKnown: a manager always; an employee once loaded; nothing for an unknown role', () => {
    expect(switchesKnown('manager', undefined)).toBe(true);
    expect(switchesKnown('employee', undefined)).toBe(false);
    expect(switchesKnown('employee', EMPLOYEE_SWITCH_DEFAULTS)).toBe(true);
    expect(canDo('admin', 'create_items', undefined)).toBe(false);
  });
});
