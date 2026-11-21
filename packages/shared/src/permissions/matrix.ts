import { isMemberRole, type MemberRole } from '../constants/members';
import type { EmployeeSwitchKey, EmployeeSwitches } from './switches';

/** A capability managers always have and employees have only while a company switch is on. */
interface Switchable<K extends EmployeeSwitchKey> {
  readonly employeeSwitch: K;
}
const switchable = <K extends EmployeeSwitchKey>(key: K): Switchable<K> => ({
  employeeSwitch: key,
});

/**
 * Role → capability matrix (PRODUCT_SPEC §2). Role-level only: ownership conditions such as
 * "own pending report" and re-authentication are checked by the service that uses them.
 * The server enforces this; the UI only reflects it (S-2). Three kinds of entry (D-135): every
 * member, managers only, or managers plus employees while a company switch is on.
 */
export const PERMISSION_MATRIX = {
  view_inventory: ['employee', 'manager'],
  view_stock_history: ['employee', 'manager'],
  adjust_stock: ['employee', 'manager'],
  /** Correct a recorded stock change with a compensating movement (D-091). */
  correct_movements: ['manager'],
  /** Send and cancel "please confirm quantity" requests (D-093); every member answers. */
  request_confirmations: ['manager'],
  /** D-201: thank last month's leader. */
  thank_leader: ['manager'],
  report_low_stock: ['employee', 'manager'],
  view_procurement_status: ['employee', 'manager'],
  /** Any active member, on a pending report; the service checks the shared throttle (D-125). */
  send_follow_up: ['employee', 'manager'],
  /** Withdraw a pending report: its reporter, or any manager (the service checks, D-125). */
  cancel_own_request: ['employee', 'manager'],
  /** Receive a delivery (D-125); employees while "Receive deliveries" is on (D-135). */
  receive_items: switchable('receiveDeliveries'),
  view_own_notifications: ['employee', 'manager'],
  /** Create (and duplicate) an item (D-077); employees while "Add items" is on (D-135). */
  create_items: switchable('addItems'),
  /** Edit an item's details (D-135); employees while "Edit item details" is on. */
  edit_item_details: switchable('editItems'),
  /** Create a category; renaming, archiving and restoring stay with manage_catalog (D-077). */
  create_categories: ['employee', 'manager'],
  /**
   * Create a custom field from the item form's "Add custom field" (D-131); employees while "Add
   * custom fields" is on (D-135). A required field is manager-only whatever it says (D-134).
   */
  create_custom_fields: switchable('addCustomFields'),
  /** Add, replace and remove an item's photo, on an active item (D-094). */
  manage_item_photos: ['employee', 'manager'],
  /** Archive and restore items; suppliers, locations; editing custom fields. Never switchable. */
  manage_catalog: ['manager'],
  /** Enter, change and clear an item's unit cost (D-136): managers always, never switchable. */
  manage_item_costs: ['manager'],
  /** Minimum and Reorder up to (D-131); employees while "Set low-stock levels" is on (D-135). */
  configure_stock_levels: switchable('setStockLevels'),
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
} as const satisfies Record<string, readonly MemberRole[] | Switchable<EmployeeSwitchKey>>;

type Matrix = typeof PERMISSION_MATRIX;
export type Capability = keyof Matrix;
/** Capabilities an employee holds only while a company switch is on (D-135). */
export type SwitchableCapability = {
  [K in Capability]: Matrix[K] extends Switchable<EmployeeSwitchKey> ? K : never;
}[Capability];
/** Capabilities that depend on the role alone. */
export type FixedCapability = Exclude<Capability, SwitchableCapability>;

export const CAPABILITIES = Object.keys(PERMISSION_MATRIX) as Capability[];

export function isSwitchableCapability(capability: Capability): capability is SwitchableCapability {
  const entry: unknown = PERMISSION_MATRIX[capability];
  return typeof entry === 'object' && entry !== null && 'employeeSwitch' in entry;
}

/** The switch that gives employees a switchable capability. */
export function switchFor(capability: SwitchableCapability): EmployeeSwitchKey {
  return (PERMISSION_MATRIX[capability] as Switchable<EmployeeSwitchKey>).employeeSwitch;
}

/**
 * Manager-only whatever any setting says (D-135 §1). A test fails if one of these is ever made
 * switchable or given to employees.
 */
export const NEVER_SWITCHABLE: readonly FixedCapability[] = Object.freeze([
  'correct_movements',
  'request_confirmations',
  'thank_leader',
  'manage_catalog',
  'manage_item_costs',
  'manage_purchasing',
  'import_data',
  'export_data',
  'view_members',
  'manage_members',
  'leave_company',
  'manage_settings',
  'deactivate_company',
  'view_audit_log',
  'manage_billing',
  'delete_company',
]);

/**
 * `role` is typically read from Firestore, so it is `unknown`: anything that is not exactly a
 * known role (a removed role, a typo, "admin", "owner") has no capabilities. Only for capabilities
 * that depend on the role alone: a switchable one needs the company's switches, so it goes
 * through `resolveCapability` (passing one here is a type error, D-135).
 */
export function hasCapability(role: unknown, capability: FixedCapability): boolean {
  if (!isMemberRole(role)) return false;
  const entry: unknown = PERMISSION_MATRIX[capability];
  // A switchable capability reached here through a cast: fail closed.
  return Array.isArray(entry) && (entry as readonly MemberRole[]).includes(role);
}

/**
 * The one answer to "may this member do this in this company" (D-135): the role, and for a
 * switchable capability the company's switch. Managers are never limited by a switch.
 */
export function resolveCapability(
  role: unknown,
  capability: Capability,
  switches: EmployeeSwitches,
): boolean {
  if (!isMemberRole(role)) return false;
  if (!isSwitchableCapability(capability)) return hasCapability(role, capability);
  return role === 'manager' || switches[switchFor(capability)];
}

/**
 * Whether the role could hold the capability under some switch setting: the pipeline's first,
 * membership-only check. The switch itself is applied once the company document is read
 * (`checkCompanyAccess`), so this alone never authorizes anything switchable.
 */
export function mayHoldCapability(role: unknown, capability: Capability): boolean {
  if (!isMemberRole(role)) return false;
  return isSwitchableCapability(capability) || hasCapability(role, capability);
}
