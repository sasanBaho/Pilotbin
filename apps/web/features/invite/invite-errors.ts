import { callableErrorCode, rateLimitedMessage } from '../../lib/errors/callable-error';

/** What the invite page does with a failed acceptInvite (D-067, D-068). */
export type AcceptFailure =
  | { kind: 'invalid' }
  | { kind: 'mismatch' }
  | { kind: 'verify_email' }
  | { kind: 'sign_in' }
  | { kind: 'message'; text: string };

export const INVITE_MESSAGES = {
  retry: "We couldn't accept the invitation. Check your connection and try again.",
  noEmail: 'This account has no email address. Sign in with an email account to join.',
} as const;

export function acceptFailure(error: unknown): AcceptFailure {
  switch (callableErrorCode(error)) {
    // One answer for every unusable invite; INVALID_INPUT means a malformed link reached the
    // server, which looks the same to the person holding it.
    case 'INVITE_INVALID':
    case 'INVALID_INPUT':
      return { kind: 'invalid' };
    case 'INVITE_EMAIL_MISMATCH':
      return { kind: 'mismatch' };
    case 'EMAIL_NOT_VERIFIED':
      return { kind: 'verify_email' };
    case 'UNAUTHENTICATED':
      return { kind: 'sign_in' };
    case 'EMAIL_REQUIRED':
      return { kind: 'message', text: INVITE_MESSAGES.noEmail };
    case 'RATE_LIMITED':
      return { kind: 'message', text: rateLimitedMessage(error) };
    default:
      return { kind: 'message', text: INVITE_MESSAGES.retry };
  }
}
