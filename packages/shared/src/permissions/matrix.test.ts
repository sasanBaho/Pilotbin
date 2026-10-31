import { describe, expect, it } from 'vitest';

import { MEMBER_ROLES } from '../constants/members';
import { CAPABILITIES, hasCapability, type Capability } from './matrix';

/**
 * PRODUCT_SPEC §2, transcribed independently of the implementation: E = employee, M = manager.
 * A change to either the spec or the matrix must update this table on purpose.
 */
const SPEC: Record<Capability, { employee: boolean; manager: boolean }> = {
  view_inventory: { employee: true, manager: true },
  view_stock_history: { employee: true, manager: true },
  adjust_stock: { employee: true, manager: true },
  correct_movements: { employee: false, manager: true },
  report_low_stock: { employee: true, manager: true },
  view_procurement_status: { employee: true, manager: true },
  send_follow_up: { employee: true, manager: true },
  cancel_own_request: { employee: true, manager: true },
  receive_items: { employee: true, manager: true },
  view_own_notifications: { employee: true, manager: true },
  create_items: { employee: true, manager: true },
  create_categories: { employee: true, manager: true },
  create_custom_fields: { employee: true, manager: true },
  manage_item_photos: { employee: true, manager: true },
  manage_catalog: { employee: false, manager: true },
  configure_stock_levels: { employee: true, manager: true },
  manage_purchasing: { employee: false, manager: true },
  import_data: { employee: false, manager: true },
  export_data: { employee: false, manager: true },
  view_members: { employee: false, manager: true },
  manage_members: { employee: false, manager: true },
  request_confirmations: { employee: false, manager: true },
  leave_company: { employee: false, manager: true },
  manage_settings: { employee: false, manager: true },
  deactivate_company: { employee: false, manager: true },
  view_audit_log: { employee: false, manager: true },
  manage_billing: { employee: false, manager: true },
  delete_company: { employee: false, manager: true },
};

describe('permission matrix (TEST_STRATEGY §2: every capability × role)', () => {
  it('covers exactly the capabilities in the spec table', () => {
    expect([...CAPABILITIES].sort()).toEqual(Object.keys(SPEC).sort());
  });

  const cases = CAPABILITIES.flatMap((capability) =>
    MEMBER_ROLES.map((role) => [capability, role, SPEC[capability][role]] as const),
  );

  it.each(cases)('%s for %s → %s', (capability, role, expected) => {
    expect(hasCapability(role, capability)).toBe(expected);
  });

  it('managers can do everything employees can', () => {
    for (const capability of CAPABILITIES) {
      if (hasCapability('employee', capability)) {
        expect(hasCapability('manager', capability), capability).toBe(true);
      }
    }
  });
});

describe('hasCapability with untrusted role values', () => {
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
  ])('grants nothing to %j', (role) => {
    for (const capability of CAPABILITIES) {
      expect(hasCapability(role, capability), capability).toBe(false);
    }
  });
});
