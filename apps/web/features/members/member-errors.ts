import { callableErrorCode, rateLimitedMessage } from '../../lib/errors/callable-error';
import { STILL_NOT_CONFIRMED } from './recent-sign-in';
import { READ_ONLY_REFUSAL } from '../company/read-only-text';

export const MEMBER_MESSAGES = {
  limit:
    "Your plan's member limit is reached. Revoke a pending invite or remove a member to free a place.",
  lastManager: 'A company needs at least one manager. Make someone else a manager first.',
  notFound: 'That person is no longer a member.',
  denied: 'You no longer have permission to do this.',
  /** A refusal (ENTITLEMENT_READ_ONLY): the cause isn't in it; the page's banner says why (D-120). */
  readOnly: READ_ONLY_REFUSAL,
  blocked: 'Access to this company is suspended.',
  invalid: 'Check the details and try again.',
  signIn: 'Your session ended. Sign in again.',
  retry: "That didn't work. Check your connection and try again.",
} as const;

/**
 * The message for a failed member action (D-068 §4.1). Never the code or the server's wording.
 * RECENT_SIGN_IN_REQUIRED only gets here after the re-authentication retry also failed.
 * `email` is what the manager typed, for MEMBER_EXISTS.
 */
export function memberActionMessage(error: unknown, email?: string): string {
  switch (callableErrorCode(error)) {
    case 'MEMBER_EXISTS':
      return email === undefined ? 'They are already a member.' : `${email} is already a member.`;
    case 'PLAN_LIMIT_EXCEEDED':
      return MEMBER_MESSAGES.limit;
    case 'LAST_MANAGER':
      return MEMBER_MESSAGES.lastManager;
    case 'MEMBER_NOT_FOUND':
      return MEMBER_MESSAGES.notFound;
    case 'PERMISSION_DENIED':
      return MEMBER_MESSAGES.denied;
    case 'ENTITLEMENT_READ_ONLY':
      return MEMBER_MESSAGES.readOnly;
    case 'ENTITLEMENT_BLOCKED':
      return MEMBER_MESSAGES.blocked;
    case 'RATE_LIMITED':
      return rateLimitedMessage(error);
    case 'RECENT_SIGN_IN_REQUIRED':
      return STILL_NOT_CONFIRMED;
    case 'INVALID_INPUT':
      return MEMBER_MESSAGES.invalid;
    case 'UNAUTHENTICATED':
      return MEMBER_MESSAGES.signIn;
    default:
      return MEMBER_MESSAGES.retry;
  }
}

/** The codes after which the page re-reads the company's access mode. */
export function changesEntitlement(error: unknown): boolean {
  const code = callableErrorCode(error);
  return code === 'ENTITLEMENT_READ_ONLY' || code === 'ENTITLEMENT_BLOCKED';
}
