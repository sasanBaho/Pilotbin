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
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value);
}
