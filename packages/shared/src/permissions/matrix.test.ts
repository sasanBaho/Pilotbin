import { describe, expect, it } from 'vitest';

import { MEMBER_ROLES } from '../constants/members';
import {
  CAPABILITIES,
  hasCapability,
  isSwitchableCapability,
  mayHoldCapability,
  NEVER_SWITCHABLE,
  resolveCapability,
  switchFor,
  type Capability,
} from './matrix';
import {
  EMPLOYEE_SWITCH_DEFAULTS,
  EMPLOYEE_SWITCH_KEYS,
  employeeSwitches,
  type EmployeeSwitches,
} from './switches';

/**
 * PRODUCT_SPEC §2, transcribed independently of the implementation: E = employee, M = manager.
 * `employee` is a switch name where a company switch decides it (D-135). A change to either the
 * spec or the matrix must update this table on purpose.
 */
const SPEC: Record<Capability, { employee: boolean | keyof EmployeeSwitches; manager: boolean }> = {
  view_inventory: { employee: true, manager: true },
  view_stock_history: { employee: true, manager: true },
  adjust_stock: { employee: true, manager: true },
  correct_movements: { employee: false, manager: true },
  report_low_stock: { employee: true, manager: true },
  view_procurement_status: { employee: true, manager: true },
  send_follow_up: { employee: true, manager: true },
  cancel_own_request: { employee: true, manager: true },
  receive_items: { employee: 'receiveDeliveries', manager: true },
  view_own_notifications: { employee: true, manager: true },
  create_items: { employee: 'addItems', manager: true },
  edit_item_details: { employee: 'editItems', manager: true },
  create_categories: { employee: true, manager: true },
  create_custom_fields: { employee: 'addCustomFields', manager: true },
  manage_item_photos: { employee: true, manager: true },
  manage_catalog: { employee: false, manager: true },
  manage_item_costs: { employee: false, manager: true },
  configure_stock_levels: { employee: 'setStockLevels', manager: true },
  manage_purchasing: { employee: false, manager: true },
  import_data: { employee: false, manager: true },
  export_data: { employee: false, manager: true },
  view_members: { employee: false, manager: true },
  manage_members: { employee: false, manager: true },
  request_confirmations: { employee: false, manager: true },
  thank_leader: { employee: false, manager: true },
  leave_company: { employee: false, manager: true },
  manage_settings: { employee: false, manager: true },
  deactivate_company: { employee: false, manager: true },
  view_audit_log: { employee: false, manager: true },
  manage_billing: { employee: false, manager: true },
  delete_company: { employee: false, manager: true },
};

const ALL_ON = employeeSwitches({
  employees: Object.fromEntries(EMPLOYEE_SWITCH_KEYS.map((k) => [k, true])),
});
const ALL_OFF = employeeSwitches({
  employees: Object.fromEntries(EMPLOYEE_SWITCH_KEYS.map((k) => [k, false])),
});

describe('permission matrix (TEST_STRATEGY §2: every capability × role × switch)', () => {
  it('covers exactly the capabilities in the spec table', () => {
    expect([...CAPABILITIES].sort()).toEqual(Object.keys(SPEC).sort());
  });

  const cases = CAPABILITIES.flatMap((capability) =>
    MEMBER_ROLES.flatMap((role) =>
      (['on', 'off'] as const).map((state) => [capability, role, state] as const),
    ),
  );

  it.each(cases)('%s for %s, switches %s', (capability, role, state) => {
    const spec = SPEC[capability][role];
    const expected = typeof spec === 'boolean' ? spec : state === 'on';
    expect(resolveCapability(role, capability, state === 'on' ? ALL_ON : ALL_OFF)).toBe(expected);
  });

  it('switchable exactly where the spec names a switch, and with that switch', () => {
    for (const capability of CAPABILITIES) {
      const spec = SPEC[capability].employee;
      expect(isSwitchableCapability(capability), capability).toBe(typeof spec === 'string');
      if (typeof spec === 'string' && isSwitchableCapability(capability)) {
        expect(switchFor(capability)).toBe(spec);
      }
    }
  });

  it('each switch decides its own capability only', () => {
    for (const key of EMPLOYEE_SWITCH_KEYS) {
      const only = employeeSwitches({ employees: { ...ALL_OFF, [key]: true } });
      for (const capability of CAPABILITIES) {
        const spec = SPEC[capability].employee;
        const expected = typeof spec === 'boolean' ? spec : spec === key;
        expect(resolveCapability('employee', capability, only), `${key} → ${capability}`).toBe(
          expected,
        );
      }
    }
  });

  it('managers can do everything employees can, and are never limited by a switch', () => {
    for (const capability of CAPABILITIES) {
      expect(resolveCapability('manager', capability, ALL_OFF), capability).toBe(true);
      if (resolveCapability('employee', capability, ALL_ON)) {
        expect(resolveCapability('manager', capability, ALL_ON), capability).toBe(true);
      }
    }
  });

  it('hasCapability agrees with the spec for the capabilities the role alone decides', () => {
    for (const capability of CAPABILITIES) {
      if (isSwitchableCapability(capability)) continue;
      for (const role of MEMBER_ROLES) {
        expect(hasCapability(role, capability), `${capability} ${role}`).toBe(
          SPEC[capability][role],
        );
      }
    }
  });

  it('hasCapability refuses a switchable capability: a type error, and false if forced', () => {
    // @ts-expect-error: a switchable capability needs the company's switches (D-135).
    expect(hasCapability('manager', 'create_items')).toBe(false);
  });

  it('mayHoldCapability is the membership-only first check: provisional for switchable ones', () => {
    for (const capability of CAPABILITIES) {
      const spec = SPEC[capability].employee;
      expect(mayHoldCapability('employee', capability), capability).toBe(spec !== false);
      expect(mayHoldCapability('manager', capability), capability).toBe(true);
    }
  });
});

describe('the never-switchable list (D-135 §1)', () => {
  it('holds exactly the manager-only capabilities, none switchable', () => {
    const managerOnly = CAPABILITIES.filter((c) => SPEC[c].employee === false);
    expect([...NEVER_SWITCHABLE].sort()).toEqual(managerOnly.sort());
    for (const capability of NEVER_SWITCHABLE) {
      expect(isSwitchableCapability(capability), capability).toBe(false);
      expect(resolveCapability('employee', capability, ALL_ON), capability).toBe(false);
    }
  });

  it('is frozen', () => {
    expect(Object.isFrozen(NEVER_SWITCHABLE)).toBe(true);
  });
});

describe('employee switches: the defaults and what is stored (D-135)', () => {
  it('pins every default: today’s behaviour, only editing off', () => {
    expect(EMPLOYEE_SWITCH_DEFAULTS).toEqual({
      addItems: true,
      editItems: false,
      setStockLevels: true,
      addCustomFields: true,
      receiveDeliveries: true,
      // A view switch (D-136): employees see no costs until a manager turns it on.
      seeItemCosts: false,
    });
    expect(Object.isFrozen(EMPLOYEE_SWITCH_DEFAULTS)).toBe(true);
  });

  it('nothing stored, an empty object, or missing keys mean the defaults', () => {
    expect(employeeSwitches(undefined)).toEqual(EMPLOYEE_SWITCH_DEFAULTS);
    expect(employeeSwitches(null)).toEqual(EMPLOYEE_SWITCH_DEFAULTS);
    expect(employeeSwitches({})).toEqual(EMPLOYEE_SWITCH_DEFAULTS);
    expect(employeeSwitches({ employees: {} })).toEqual(EMPLOYEE_SWITCH_DEFAULTS);
    expect(employeeSwitches({ employees: { editItems: true } })).toEqual({
      ...EMPLOYEE_SWITCH_DEFAULTS,
      editItems: true,
    });
    expect(employeeSwitches({ employees: { addItems: false } }).addItems).toBe(false);
  });

  it('with nothing stored, employees can do exactly what they could before switches', () => {
    const defaults = employeeSwitches(undefined);
    expect(resolveCapability('employee', 'create_items', defaults)).toBe(true);
    expect(resolveCapability('employee', 'configure_stock_levels', defaults)).toBe(true);
    expect(resolveCapability('employee', 'create_custom_fields', defaults)).toBe(true);
    expect(resolveCapability('employee', 'receive_items', defaults)).toBe(true);
    expect(resolveCapability('employee', 'edit_item_details', defaults)).toBe(false);
  });
});

describe('untrusted role values', () => {
  it.each([
    ['admin'],
    ['owner'],
    ['platformAdmin'],
    ['Manager'],
    [' manager'],
    [''],
    [null],
    [undefined],
    [42],
    [{ role: 'manager' }],
    [['manager']],
  ])('grant nothing to %j', (role) => {
    for (const capability of CAPABILITIES) {
      expect(resolveCapability(role, capability, ALL_ON), capability).toBe(false);
      expect(mayHoldCapability(role, capability), capability).toBe(false);
      if (!isSwitchableCapability(capability)) {
        expect(hasCapability(role, capability), capability).toBe(false);
      }
    }
  });
});
