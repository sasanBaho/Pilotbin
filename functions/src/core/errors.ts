import { AUTO_ID_PATTERN, type ErrorCode, type RateLimitName } from '@pilotbin/shared';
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
  REQUEST_ALREADY_OPEN: 'already-exists',
  REQUEST_NOT_PENDING: 'failed-precondition',
  REQUEST_NOT_ORDERED: 'failed-precondition',
  FOLLOW_UP_TOO_SOON: 'failed-precondition',
  FOLLOW_UP_LIMIT_REACHED: 'failed-precondition',
  FOLLOW_UPS_OFF: 'failed-precondition',
  ITEM_ON_ORDER: 'failed-precondition',
  ARRIVAL_DATE_INVALID: 'invalid-argument',
  ARRIVAL_CHANGE_LIMIT_REACHED: 'failed-precondition',
  RECEIPT_LIMIT_REACHED: 'failed-precondition',
  DELIVERY_NOT_CORRECTABLE: 'failed-precondition',
  COST_HISTORY_FULL: 'failed-precondition',
  IMPORT_FILE_TYPE: 'invalid-argument',
  IMPORT_FILE_PROTECTED: 'invalid-argument',
  IMPORT_FILE_UNSAFE: 'invalid-argument',
  IMPORT_FILE_UNREADABLE: 'invalid-argument',
  IMPORT_FILE_TOO_LARGE: 'invalid-argument',
  IMPORT_TOO_MANY_ROWS: 'invalid-argument',
  IMPORT_TOO_MANY_COLUMNS: 'invalid-argument',
  IMPORT_IN_PROGRESS: 'failed-precondition',
  IMPORT_NOT_READY: 'failed-precondition',
  IMPORT_EXPIRED: 'failed-precondition',
  IMPORT_MAPPING_INVALID: 'invalid-argument',
  TEMPLATE_LIMIT_REACHED: 'failed-precondition',
  LAST_MANAGER: 'failed-precondition',
  RECENT_SIGN_IN_REQUIRED: 'failed-precondition',
  SITE_FORMS_OFF: 'unavailable',
  SIGN_UP_CLOSED: 'failed-precondition',
  EXPORT_HISTORY_TOO_LARGE: 'failed-precondition',
  EXPORT_TOO_LARGE: 'failed-precondition',
  EXPORT_TIMEOUT: 'deadline-exceeded',
  BILLING_UNAVAILABLE: 'failed-precondition',
  ALREADY_SUBSCRIBED: 'failed-precondition',
  CHECKOUT_IN_PROGRESS: 'failed-precondition',
  NO_BILLING_ACCOUNT: 'failed-precondition',
  COMPANY_DEACTIVATED: 'failed-precondition',
  SMS_UNAVAILABLE: 'failed-precondition',
  SMS_NOT_ON_PLAN: 'failed-precondition',
  SMS_OPTED_OUT: 'failed-precondition',
  SMS_CODE_INVALID: 'invalid-argument',
  SMS_NO_PHONE: 'failed-precondition',
  SMS_SEND_FAILED: 'unavailable',
  INTERNAL: 'internal',
};

/**
 * What an error may tell the client beyond its code, one shape per code (toHttpsError checks
 * both): when to retry (RATE_LIMITED, D-066), the open report an item already has
 * (REQUEST_ALREADY_OPEN, D-125: every member reads it on the item anyway), when a follow-up
 * becomes possible (FOLLOW_UP_TOO_SOON, D-125), and how many stock changes a period holds
 * (EXPORT_HISTORY_TOO_LARGE, D-173: a manager's own company's count).
 */
export type ErrorDetails =
  | { retryAfterSeconds: number }
  | { purchaseRequestId: string }
  | { availableAtMs: number }
  | { jobId: string }
  | { historyRows: number };

/**
 * An expected failure with a stable code. Services throw these; the wrapper maps them.
 * `reason` is for server logs only and never leaves the callable (e.g. why access was denied).
 */
export class AppError extends Error {
  override readonly name = 'AppError';
  constructor(
    readonly code: ErrorCode,
    readonly reason?: string,
    /** Sent to the client only in its code's shape (ErrorDetails); see toHttpsError. */
    readonly details?: ErrorDetails,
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

/** The one detail each code may carry, checked at run time; anything else is dropped. */
function allowedDetails(code: ErrorCode, details: ErrorDetails | undefined): ErrorDetails | null {
  if (details === undefined) return null;
  if (code === 'RATE_LIMITED' && 'retryAfterSeconds' in details) {
    const seconds = details.retryAfterSeconds;
    const ok = Number.isInteger(seconds) && seconds >= 1 && seconds <= 86_400;
    return ok ? { retryAfterSeconds: seconds } : null;
  }
  if (code === 'REQUEST_ALREADY_OPEN' && 'purchaseRequestId' in details) {
    const id = details.purchaseRequestId;
    return typeof id === 'string' && AUTO_ID_PATTERN.test(id) ? { purchaseRequestId: id } : null;
  }
  if (code === 'IMPORT_IN_PROGRESS' && 'jobId' in details) {
    const id = details.jobId;
    return typeof id === 'string' && AUTO_ID_PATTERN.test(id) ? { jobId: id } : null;
  }
  if (
    (code === 'FOLLOW_UP_TOO_SOON' || code === 'CHECKOUT_IN_PROGRESS') &&
    'availableAtMs' in details
  ) {
    const ms = details.availableAtMs;
    return Number.isSafeInteger(ms) && ms >= 0 ? { availableAtMs: ms } : null;
  }
  if (code === 'EXPORT_HISTORY_TOO_LARGE' && 'historyRows' in details) {
    const rows = details.historyRows;
    return Number.isSafeInteger(rows) && rows >= 0 ? { historyRows: rows } : null;
  }
  return null;
}

/**
 * The only shape errors leave a callable in: Firebase code + stable machine code. Five codes may
 * carry one detail each (ErrorDetails): RATE_LIMITED `{ retryAfterSeconds }` (whole seconds,
 * 1–86400), REQUEST_ALREADY_OPEN `{ purchaseRequestId }` (an auto ID), FOLLOW_UP_TOO_SOON
 * `{ availableAtMs }`, IMPORT_IN_PROGRESS `{ jobId }` (an auto ID) and EXPORT_HISTORY_TOO_LARGE
 * `{ historyRows }` (a whole number, D-173); nothing else is ever sent.
 */
export function toHttpsError(code: ErrorCode, details?: ErrorDetails): HttpsError {
  const allowed = allowedDetails(code, details);
  return allowed === null
    ? new HttpsError(HTTPS_CODE[code], code)
    : new HttpsError(HTTPS_CODE[code], code, allowed);
}
