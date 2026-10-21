import { isErrorCode, type ErrorCode } from '@pilotbin/shared';

/**
 * What the create-company screen does with a failed call. Every createCompany failure code maps
 * to one of these; anything else (network, timeout, App Check, unknown) is `retry`. Messages are
 * plain and never include the code, the server's wording, or anything about other accounts.
 */
export type CreateCompanyFailure =
  | { kind: 'limit' }
  | { kind: 'verify_email' }
  | { kind: 'sign_in' }
  | { kind: 'message'; text: string };

export const CREATE_COMPANY_MESSAGES = {
  retry:
    "We couldn't create your company. Check your connection and try again. Trying again won't create it twice.",
  invalid: 'Check the company name and try again.',
  noEmail: 'This account has no email address. Sign in with an email account to create a company.',
  rateLimited: 'Too many attempts. Wait a minute and try again.',
} as const;

/**
 * The callable's stable code. Callables send it as the error message (functions/core/errors);
 * the Firebase client appends the HTTP status, so the message arrives as "CODE [400]".
 */
function serverCode(error: unknown): ErrorCode | null {
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message !== 'string') return null;
  const code = /^([A-Z_]+)(?: \[\d{3}\])?$/.exec(message)?.[1];
  return isErrorCode(code) ? code : null;
}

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
    return CREATE_COMPANY_MESSAGES.rateLimited;
  }
  if (seconds < 60) {
    return `Too many attempts. Try again in ${String(seconds)} second${seconds === 1 ? '' : 's'}.`;
  }
  const minutes = Math.ceil(seconds / 60);
  return `Too many attempts. Try again in ${String(minutes)} minute${minutes === 1 ? '' : 's'}.`;
}

export function createCompanyFailure(error: unknown): CreateCompanyFailure {
  switch (serverCode(error)) {
    case 'COMPANY_LIMIT_REACHED':
      return { kind: 'limit' };
    case 'EMAIL_NOT_VERIFIED':
      return { kind: 'verify_email' };
    case 'UNAUTHENTICATED':
      return { kind: 'sign_in' };
    case 'INVALID_INPUT':
      return { kind: 'message', text: CREATE_COMPANY_MESSAGES.invalid };
    case 'EMAIL_REQUIRED':
      return { kind: 'message', text: CREATE_COMPANY_MESSAGES.noEmail };
    case 'RATE_LIMITED':
      return { kind: 'message', text: rateLimitedMessage(error) };
    // Not returned by createCompany (company-scoped write codes, D-058/D-059, and the member and
    // invite codes, D-067); generic if seen.
    case 'ENTITLEMENT_READ_ONLY':
    case 'ENTITLEMENT_BLOCKED':
    case 'STALE_VERSION':
    case 'PLAN_LIMIT_EXCEEDED':
    case 'INVITE_INVALID':
    case 'INVITE_EMAIL_MISMATCH':
    case 'MEMBER_EXISTS':
    case 'MEMBER_NOT_FOUND':
    case 'LAST_MANAGER':
    case 'RECENT_SIGN_IN_REQUIRED':
    case 'PERMISSION_DENIED':
    case 'INTERNAL':
    case null:
      return { kind: 'message', text: CREATE_COMPANY_MESSAGES.retry };
  }
}
