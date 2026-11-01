/**
 * Company-wide employee switches (D-135): what a company's managers let every employee do. Stored
 * as `companies/{cid}.settings.employees`, optional and partial; anything missing takes its
 * default, and every default equals the behaviour before switches existed, so no company needs a
 * migration. Managers are never limited by a switch.
 */
export const EMPLOYEE_SWITCH_KEYS = [
  /** Add items, and Duplicate (D-077, D-098). */
  'addItems',
  /** Edit an item's details (never its unit, quantity or status). */
  'editItems',
  /** Minimum and Reorder up to: on new items; on existing ones with editItems too (D-131). */
  'setStockLevels',
  /** Add a custom field from the item form; a required one stays manager-only (D-131, D-134). */
  'addCustomFields',
  /** Receive a delivery for an item on order (FR-PUR-04, D-125). */
  'receiveDeliveries',
] as const;
export type EmployeeSwitchKey = (typeof EMPLOYEE_SWITCH_KEYS)[number];

/**
 * Switches that let employees **see** something, never do it (D-136): "See item costs". Enforced
 * by a Firestore rule that reads the company document, not by a capability, so they are kept apart
 * from the action switches above: the matrix, Settings' list and the writer's input use those.
 * Slice A2 reads it only; nothing writes it until slice A3.
 */
export const EMPLOYEE_VIEW_SWITCH_KEYS = ['seeItemCosts'] as const;
export type EmployeeViewSwitchKey = (typeof EMPLOYEE_VIEW_SWITCH_KEYS)[number];
export type AnyEmployeeSwitchKey = EmployeeSwitchKey | EmployeeViewSwitchKey;
export const ALL_EMPLOYEE_SWITCH_KEYS: readonly AnyEmployeeSwitchKey[] = [
  ...EMPLOYEE_SWITCH_KEYS,
  ...EMPLOYEE_VIEW_SWITCH_KEYS,
];

export type EmployeeSwitches = Readonly<Record<AnyEmployeeSwitchKey, boolean>>;

/**
 * Today's behaviour (D-135): only editing is off; and costs are hidden from employees (D-136).
 * A test pins every value, and another pins the rule's own `seeItemCosts` default to this one.
 */
export const EMPLOYEE_SWITCH_DEFAULTS: EmployeeSwitches = Object.freeze({
  addItems: true,
  editItems: false,
  setStockLevels: true,
  addCustomFields: true,
  receiveDeliveries: true,
  seeItemCosts: false,
});

/** What a company's settings hold: possibly nothing, possibly only some keys. */
export interface StoredEmployeeSwitches {
  readonly employees?: { readonly [K in AnyEmployeeSwitchKey]?: boolean | undefined } | undefined;
}

/** The company's switches: what is stored, over the defaults. */
export function employeeSwitches(
  settings: StoredEmployeeSwitches | null | undefined,
): EmployeeSwitches {
  const stored = settings?.employees ?? {};
  const merged = { ...EMPLOYEE_SWITCH_DEFAULTS };
  for (const key of ALL_EMPLOYEE_SWITCH_KEYS) {
    const value = stored[key];
    if (typeof value === 'boolean') merged[key] = value;
  }
  return Object.freeze(merged);
}
