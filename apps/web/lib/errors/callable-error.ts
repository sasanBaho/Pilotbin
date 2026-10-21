import { isErrorCode, type ErrorCode } from '@pilotbin/shared';

/**
 * A callable's stable code. Callables send it as the error message (functions/core/errors); the
 * Firebase client appends the HTTP status, so it arrives as "CODE [400]". Anything else (network,
 * App Check, a message that merely contains a code) is null.
 */
export function callableErrorCode(error: unknown): ErrorCode | null {
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message !== 'string') return null;
  const code = /^([A-Z_]+)(?: \[\d{3}\])?$/.exec(message)?.[1];
  return isErrorCode(code) ? code : null;
}

export const RATE_LIMITED_FALLBACK = 'Too many attempts. Wait a minute and try again.';

/**
 * RATE_LIMITED carries `details.retryAfterSeconds` (D-066), the only detail a callable sends.
 * Anything missing or odd falls back to the plain message.
 */
export function rateLimitedMessage(error: unknown): string {
  const seconds = (error as { details?: { retryAfterSeconds?: unknown } } | null)?.details
    ?.retryAfterSeconds;
  if (
    typeof seconds !== 'number' ||
    !Number.isInteger(seconds) ||
    seconds < 1 ||
    seconds > 86_400
  ) {
    return RATE_LIMITED_FALLBACK;
  }
  if (seconds < 60) {
    return `Too many attempts. Try again in ${String(seconds)} second${seconds === 1 ? '' : 's'}.`;
  }
  const minutes = Math.ceil(seconds / 60);
  return `Too many attempts. Try again in ${String(minutes)} minute${minutes === 1 ? '' : 's'}.`;
}
