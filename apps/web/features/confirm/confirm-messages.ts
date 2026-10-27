import {
  CONFIRM_REQUEST_MAX_ITEMS,
  CONFIRM_REQUEST_MAX_OPEN,
  type SendConfirmRequestResult,
} from '@pilotbin/shared';

import { callableErrorCode, rateLimitedMessage } from '../../lib/errors/callable-error';
import { MEMBER_MESSAGES } from '../members/member-errors';

/** "Please confirm quantity" (D-093, D-109): the manager's screens. */
export const CONFIRM_MESSAGES = {
  defaultMessage: 'Please confirm quantity. Thanks!',
  readOnly: 'Your trial has ended, so requests are turned off.',
  failed:
    "We couldn't send it. Check your connection and try again. Trying again won't send it twice.",
  limit: `There are already ${String(CONFIRM_REQUEST_MAX_OPEN)} open requests. Cancel one, or wait until some are answered, before sending another.`,
  tooManyUnknown: `It has more than ${String(CONFIRM_REQUEST_MAX_ITEMS)} active items. A request can ask about at most ${String(CONFIRM_REQUEST_MAX_ITEMS)}: split them across smaller categories or locations, or ask about a narrower group.`,
  tooMany: (name: string, count: number) =>
    `“${name}” has ${String(count)} active items. A request can ask about at most ${String(CONFIRM_REQUEST_MAX_ITEMS)}: split them across smaller categories or locations, or ask about a narrower group.`,
  notFound: 'It no longer exists. Refresh and try again.',
  archived: 'This item is archived, so nobody can be asked about it.',
  nothingEmpty: (name: string) => `Nothing to send: “${name}” has no active items.`,
  nothingWaiting: 'Nothing to send: every item here is already waiting for a confirmation.',
  cancelled: 'Request cancelled. Items not answered yet are no longer waiting.',
  cancelFailed: "We couldn't cancel it. Check your connection and try again.",
} as const;

/** "Asked the team to confirm 12 items." plus the skipped line, or the nothing-to-send line. */
export function sendResultText(result: SendConfirmRequestResult, name: string): string {
  if (result.confirmRequestId === null) {
    return result.skipped > 0
      ? CONFIRM_MESSAGES.nothingWaiting
      : CONFIRM_MESSAGES.nothingEmpty(name);
  }
  const asked =
    result.itemCount === 1
      ? 'Asked the team to confirm 1 item.'
      : `Asked the team to confirm ${String(result.itemCount)} items.`;
  if (result.skipped === 0) return asked;
  const skipped =
    result.skipped === 1
      ? '1 item was already waiting for a confirmation and was skipped.'
      : `${String(result.skipped)} items were already waiting for a confirmation and were skipped.`;
  return `${asked} ${skipped}`;
}

/** Why a send failed, in words; `count` is the scope's active items when it is known. */
export function sendErrorText(error: unknown, name: string, count: number | null): string {
  switch (callableErrorCode(error)) {
    case 'CONFIRM_TOO_MANY_ITEMS':
      return count === null
        ? CONFIRM_MESSAGES.tooManyUnknown
        : CONFIRM_MESSAGES.tooMany(name, count);
    case 'CONFIRM_LIMIT_REACHED':
      return CONFIRM_MESSAGES.limit;
    case 'ENTRY_NOT_FOUND':
      return CONFIRM_MESSAGES.notFound;
    case 'ITEM_ARCHIVED':
      return CONFIRM_MESSAGES.archived;
    case 'ENTITLEMENT_READ_ONLY':
      return CONFIRM_MESSAGES.readOnly;
    case 'ENTITLEMENT_BLOCKED':
      return MEMBER_MESSAGES.blocked;
    case 'PERMISSION_DENIED':
      return MEMBER_MESSAGES.denied;
    case 'RATE_LIMITED':
      return rateLimitedMessage(error);
    default:
      return CONFIRM_MESSAGES.failed;
  }
}
