import type { ErrorCode, RateLimitName } from '@pilotbin/shared';

// No firebase-functions import here: the operator tools (scripts/operator/dist) bundle this
// module and only have firebase-admin. The callable error shape lives in https-error.ts.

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
