import type { ErrorCode, RateLimitName } from '@pilotbin/shared';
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
  INVITE_INVALID: 'failed-precondition',
  INVITE_EMAIL_MISMATCH: 'failed-precondition',
  MEMBER_EXISTS: 'already-exists',
  NAME_TAKEN: 'already-exists',
  NAME_TAKEN_ARCHIVED: 'already-exists',
  SKU_TAKEN: 'already-exists',
  SKU_TAKEN_ARCHIVED: 'already-exists',
  MEMBER_NOT_FOUND: 'not-found',
  ENTRY_NOT_FOUND: 'not-found',
  ENTRY_LIMIT_REACHED: 'failed-precondition',
  FIELD_LIMIT_REACHED: 'failed-precondition',
  ENTRY_ARCHIVED: 'failed-precondition',
  UNIT_LIMIT_REACHED: 'failed-precondition',
  UNIT_CHANGE_NEEDS_CONFIRMATION: 'failed-precondition',
  ITEM_ARCHIVED: 'failed-precondition',
  STOCK_LEVELS_MANAGERS_ONLY: 'permission-denied',
  NEGATIVE_STOCK_NOT_ALLOWED: 'failed-precondition',
  QUANTITY_CHANGED: 'aborted',
  MOVEMENT_NOT_CORRECTABLE: 'failed-precondition',
  ALREADY_CORRECTED: 'already-exists',
  PHOTO_INVALID: 'invalid-argument',
  UPLOAD_EXPIRED: 'failed-precondition',
  CONFIRM_LIMIT_REACHED: 'failed-precondition',
  CONFIRM_TOO_MANY_ITEMS: 'failed-precondition',
  LAST_MANAGER: 'failed-precondition',
  RECENT_SIGN_IN_REQUIRED: 'failed-precondition',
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
    /** Sent to the client only for RATE_LIMITED (D-066); see toHttpsError. */
    readonly details?: { retryAfterSeconds: number },
  ) {
    super(code);
  }
}

/** Why a request was rate-limited (D-066): the window was full, or the counter was contended. */
export const RATE_LIMIT_CAUSES = ['count', 'contention'] as const;
export type RateLimitCause = (typeof RATE_LIMIT_CAUSES)[number];

/**
 * RATE_LIMITED with a fixed log reason (`count` | `contention`) and the limit's name, so the
 * wrapper never logs a free-text reason (such as a counter ID) for a rate-limited call.
 */
export class RateLimitedError extends AppError {
  constructor(
    readonly limit: RateLimitName,
    override readonly reason: RateLimitCause,
    retryAfterSeconds: number,
  ) {
    super('RATE_LIMITED', reason, { retryAfterSeconds });
  }
}

/**
 * The only shape errors leave a callable in: Firebase code + stable machine code. The single
 * exception is RATE_LIMITED, which may carry `{ retryAfterSeconds }` (a whole number of seconds,
 * 1–86400) so the client can say when to retry; nothing else is ever sent.
 */
export function toHttpsError(code: ErrorCode, details?: { retryAfterSeconds: number }): HttpsError {
  const seconds = details?.retryAfterSeconds;
  if (
    code === 'RATE_LIMITED' &&
    typeof seconds === 'number' &&
    Number.isInteger(seconds) &&
    seconds >= 1 &&
    seconds <= 86_400
  ) {
    return new HttpsError(HTTPS_CODE[code], code, { retryAfterSeconds: seconds });
  }
  return new HttpsError(HTTPS_CODE[code], code);
}
