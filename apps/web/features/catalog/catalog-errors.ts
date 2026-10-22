import { MAX_REFERENCE_ENTRIES, type ReferenceKind } from '@pilotbin/shared';

import { callableErrorCode, rateLimitedMessage } from '../../lib/errors/callable-error';
import { MEMBER_MESSAGES } from '../members/member-errors';

export const NOUNS: Record<ReferenceKind, { one: string; many: string; title: string }> = {
  category: { one: 'category', many: 'categories', title: 'Categories' },
  supplier: { one: 'supplier', many: 'suppliers', title: 'Suppliers' },
  location: { one: 'location', many: 'locations', title: 'Locations' },
};

export const CATALOG_MESSAGES = {
  managersOnly: 'Only managers can manage categories, suppliers and locations.',
  readOnly: 'Your trial has ended, so changes are turned off. You can still view these lists.',
  loadFailed: "We couldn't load this list. Check your connection and reload the page.",
} as const;

/**
 * The message for a failed add, edit, archive or restore (D-072, D-073). Never the code or the
 * server's wording. `name` is the name the manager typed or acted on.
 */
export function catalogActionMessage(error: unknown, kind: ReferenceKind, name: string): string {
  const noun = NOUNS[kind];
  switch (callableErrorCode(error)) {
    case 'NAME_TAKEN':
      return `There's already a ${noun.one} called “${name}”. Choose another name.`;
    case 'NAME_TAKEN_ARCHIVED':
      return `An archived ${noun.one} already uses the name “${name}”. Restore it from Archived, or choose another name.`;
    case 'ENTRY_NOT_FOUND':
      return `That ${noun.one} no longer exists.`;
    case 'ENTRY_LIMIT_REACHED':
      return `You've reached the limit of ${String(MAX_REFERENCE_ENTRIES)} ${noun.many}, archived ones included.`;
    case 'STALE_VERSION':
      return `Someone else changed this ${noun.one} while you were editing. Close this and try again.`;
    case 'PERMISSION_DENIED':
      return MEMBER_MESSAGES.denied;
    case 'ENTITLEMENT_READ_ONLY':
      return MEMBER_MESSAGES.readOnly;
    case 'ENTITLEMENT_BLOCKED':
      return MEMBER_MESSAGES.blocked;
    case 'RATE_LIMITED':
      return rateLimitedMessage(error);
    case 'INVALID_INPUT':
      return MEMBER_MESSAGES.invalid;
    case 'UNAUTHENTICATED':
      return MEMBER_MESSAGES.signIn;
    default:
      return MEMBER_MESSAGES.retry;
  }
}
