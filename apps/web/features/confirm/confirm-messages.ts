import {
  CONFIRM_AUDIENCE_MAX,
  CONFIRM_REQUEST_MAX_ITEMS,
  CONFIRM_REQUEST_MAX_OPEN,
  type SendConfirmRequestResult,
} from '@pilotbin/shared';

import { callableErrorCode, rateLimitedMessage } from '../../lib/errors/callable-error';
import { MEMBER_MESSAGES } from '../members/member-errors';
import { READ_ONLY_REFUSAL, readOnlyText } from '../company/read-only-text';

/**
 * "Please confirm quantity" (D-093, D-109): the manager's screens. The button that starts it and
 * the sheet it opens are a **stock count request** (D-150); what members answer keeps its words.
 */
export const CONFIRM_MESSAGES = {
  ask: 'Stock count request',
  askTitle: (name: string) => `Stock count request for “${name}”`,
  defaultMessage: 'Please confirm quantity. Thanks!',
  readOnly: readOnlyText('trial', 'requests'),
  failed:
    "We couldn't send it. Check your connection and try again. Trying again won't send it twice.",
  limit: `There are already ${String(CONFIRM_REQUEST_MAX_OPEN)} open requests. Cancel one, or wait until some are answered, before sending another.`,
  tooManyUnknown: `It has more than ${String(CONFIRM_REQUEST_MAX_ITEMS)} active items. A request can ask about at most ${String(CONFIRM_REQUEST_MAX_ITEMS)}: split them across smaller categories or locations, or ask about a narrower group.`,
  tooMany: (name: string, count: number) =>
    `“${name}” has ${String(count)} active items. A request can ask about at most ${String(CONFIRM_REQUEST_MAX_ITEMS)}: split them across smaller categories or locations, or ask about a narrower group.`,
  notFound: 'It no longer exists. Refresh and try again.',
  archived: 'This item is archived, so nobody can be asked about it.',
  nothingEmpty: (name: string) => `Nothing to send: “${name}” has no active items.`,
  nothingWaiting: 'Nothing to send: every item here is already in an open stock count request.',
  cancelled: 'Request cancelled. Items not answered yet are no longer waiting.',
  // Who is asked (D-111).
  memberGone: 'Someone you chose is no longer a member. Choose again, or send to everyone.',
  nobodyChosen: 'Choose at least one person, or send to everyone.',
  audienceLimit: `You can choose up to ${String(CONFIRM_AUDIENCE_MAX)} people.`,
  peopleFailed: "We couldn't load the people. Try again, or send to everyone.",
  hintEveryone: 'Everyone in the company sees it.',
  hintPeople: 'Only the people you choose see it.',
  cancelFailed: "We couldn't cancel it. Check your connection and try again.",
} as const;

/** "the team", or "3 people" / "1 person" (D-111). */
export function askedWho(people: number | null): string {
  if (people === null) return 'the team';
  return people === 1 ? '1 person' : `${String(people)} people`;
}

/**
 * "Stock count request sent to the team for 12 items." ("…to 3 people…" when people were chosen,
 * D-111; D-150's words), plus the skipped line, or the nothing-to-send line. `people` is null for
 * everyone.
 */
export function sendResultText(
  result: SendConfirmRequestResult,
  name: string,
  people: number | null = null,
): string {
  if (result.confirmRequestId === null) {
    return result.skipped > 0
      ? CONFIRM_MESSAGES.nothingWaiting
      : CONFIRM_MESSAGES.nothingEmpty(name);
  }
  const items = result.itemCount === 1 ? '1 item' : `${String(result.itemCount)} items`;
  const asked = `Stock count request sent to ${askedWho(people)} for ${items}.`;
  if (result.skipped === 0) return asked;
  const skipped =
    result.skipped === 1
      ? '1 item was already in an open stock count request and was skipped.'
      : `${String(result.skipped)} items were already in an open stock count request and were skipped.`;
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
    case 'MEMBER_NOT_FOUND':
      return CONFIRM_MESSAGES.memberGone;
    case 'ENTITLEMENT_READ_ONLY':
      // A refusal: the cause isn't in it; the page's banner says why (D-120).
      return READ_ONLY_REFUSAL;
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
