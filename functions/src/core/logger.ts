import * as logger from 'firebase-functions/logger';

/**
 * Structured log fields. Deliberately narrow: no payloads, emails, tokens, or file contents
 * ever reach logs (SECURITY §13).
 */
export interface LogContext {
  requestId: string;
  operation: string;
  uid: string | null;
  companyId?: string;
  outcome?: string;
  errorCode?: string;
  /** Internal rejection reason (AppError.reason); never sent to the caller. */
  reason?: string;
}

export function logInfo(message: string, context: LogContext): void {
  logger.info(message, context);
}

/** Logs an unexpected error by type and message only; never the request data. */
export function logUnexpected(context: LogContext, error: unknown): void {
  const errorType = error instanceof Error ? error.name : typeof error;
  logger.error('Unexpected callable error', { ...context, errorType });
}
