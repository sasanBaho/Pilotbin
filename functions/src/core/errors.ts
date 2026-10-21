import type { ErrorCode } from '@pilotbin/shared';
import { HttpsError, type FunctionsErrorCode } from 'firebase-functions/v2/https';

const HTTPS_CODE: Record<ErrorCode, FunctionsErrorCode> = {
  UNAUTHENTICATED: 'unauthenticated',
  INVALID_INPUT: 'invalid-argument',
  PERMISSION_DENIED: 'permission-denied',
  EMAIL_REQUIRED: 'failed-precondition',
  EMAIL_NOT_VERIFIED: 'failed-precondition',
  COMPANY_LIMIT_REACHED: 'failed-precondition',
  RATE_LIMITED: 'resource-exhausted',
  ENTITLEMENT_READ_ONLY: 'failed-precondition',
  ENTITLEMENT_BLOCKED: 'failed-precondition',
  STALE_VERSION: 'aborted',
  PLAN_LIMIT_EXCEEDED: 'failed-precondition',
  INTERNAL: 'internal',
};

/**
 * An expected failure with a stable code. Services throw these; the wrapper maps them.
 * `reason` is for server logs only and never leaves the callable (e.g. why access was denied).
 */
export class AppError extends Error {
  override readonly name = 'AppError';
  constructor(
    readonly code: ErrorCode,
    readonly reason?: string,
  ) {
    super(code);
  }
}

/** The only shape errors leave a callable in: Firebase code + stable machine code, nothing else. */
export function toHttpsError(code: ErrorCode): HttpsError {
  return new HttpsError(HTTPS_CODE[code], code);
}
