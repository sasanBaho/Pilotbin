/** Entitlement classes every trusted operation declares (ARCHITECTURE §7.3, D-006). */
export const OPERATION_CLASSES = [
  'read',
  'export',
  'billing',
  'write',
  'account',
  /** Deactivate and reactivate a company (D-120): full and read-only, never blocked. */
  'lifecycle',
] as const;
export type OperationClass = (typeof OPERATION_CLASSES)[number];
