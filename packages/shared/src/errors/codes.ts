/**
 * Stable, machine-readable error codes sent as the HttpsError message. The UI maps codes to
 * user messages; codes never carry internals or reveal other tenants (AI guide §3 "Errors").
 */
export const ERROR_CODES = [
  'UNAUTHENTICATED',
  'INVALID_INPUT',
  'PERMISSION_DENIED',
  'EMAIL_REQUIRED',
  'EMAIL_NOT_VERIFIED',
  'COMPANY_LIMIT_REACHED',
  'RATE_LIMITED',
  /** A write in a read-only company (expired trial, D-059). */
  'ENTITLEMENT_READ_ONLY',
  /** Any non-account operation in a blocked (suspended) company (D-059). */
  'ENTITLEMENT_BLOCKED',
  /** A plan limit (or a subscription override of it) would be exceeded (D-061). */
  'PLAN_LIMIT_EXCEEDED',
  /** Optimistic concurrency: the document changed since the caller read it (D-058). */
  'STALE_VERSION',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value);
}
