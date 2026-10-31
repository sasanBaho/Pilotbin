import { isMemberRole, type MemberRole } from '../constants/members';

/**
 * Role → capability matrix (PRODUCT_SPEC §2). Role-level only: ownership conditions such as
 * "own pending report" and re-authentication are checked by the service that uses them.
 * The server enforces this; the UI only reflects it (S-2).
 */
export const PERMISSION_MATRIX = {
  view_inventory: ['employee', 'manager'],
  view_stock_history: ['employee', 'manager'],
  adjust_stock: ['employee', 'manager'],
  /** Correct a recorded stock change with a compensating movement (D-091). */
  correct_movements: ['manager'],
  /** Send and cancel "please confirm quantity" requests (D-093); every member answers. */
  request_confirmations: ['manager'],
  report_low_stock: ['employee', 'manager'],
  view_procurement_status: ['employee', 'manager'],
  /** Any active member, on a pending report; the service checks the shared throttle (D-125). */
  send_follow_up: ['employee', 'manager'],
  /** Withdraw a pending report: its reporter, or any manager (the service checks, D-125). */
  cancel_own_request: ['employee', 'manager'],
  receive_items: ['employee', 'manager'],
  view_own_notifications: ['employee', 'manager'],
  /** Create an item (D-077); with a minimum or reorder level too since D-131. */
  create_items: ['employee', 'manager'],
  /** Create a category; renaming, archiving and restoring stay with manage_catalog (D-077). */
  create_categories: ['employee', 'manager'],
  /**
   * Create a custom field from the item form's "Add custom field" (D-131, owner); editing,
   * archiving and restoring fields stay with manage_catalog.
   */
  create_custom_fields: ['employee', 'manager'],
  /** Add, replace and remove an item's photo, on an active item (D-094). */
  manage_item_photos: ['employee', 'manager'],
  manage_catalog: ['manager'],
  /** Set a new item's minimum and reorder level (D-131, owner: every member; was managers, D-077). */
  configure_stock_levels: ['employee', 'manager'],
  /** Mark Ordered, edit arrival estimates, reject/cancel any request, consolidate. */
  manage_purchasing: ['manager'],
  import_data: ['manager'],
  export_data: ['manager'],
  /** See the member list (names, roles, emails); Security Rules allow only managers (D-096). */
  view_members: ['manager'],
  manage_members: ['manager'],
  /** Leave a company yourself (the last-manager rule still applies); employees don't (D-102). */
  leave_company: ['manager'],
  manage_settings: ['manager'],
  /** Deactivate and reactivate the company (D-120); any manager. */
  deactivate_company: ['manager'],
  view_audit_log: ['manager'],
  manage_billing: ['manager'],
  /** Also needs recent re-authentication and typed confirmation. */
  delete_company: ['manager'],
} as const satisfies Record<string, readonly MemberRole[]>;

export type Capability = keyof typeof PERMISSION_MATRIX;

export const CAPABILITIES = Object.keys(PERMISSION_MATRIX) as Capability[];

/**
 * `role` is typically read from Firestore, so it is `unknown`: anything that is not exactly a
 * known role (a removed role, a typo, "admin", "owner") has no capabilities.
 */
export function hasCapability(role: unknown, capability: Capability): boolean {
  if (!isMemberRole(role)) return false;
  return (PERMISSION_MATRIX[capability] as readonly MemberRole[]).includes(role);
}
