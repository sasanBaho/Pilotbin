import {
  MAX_ACTIVE_CUSTOM_FIELDS,
  MAX_CUSTOM_FIELDS,
  MAX_REFERENCE_ENTRIES,
  type ReferenceKind,
} from '@pilotbin/shared';

import { callableErrorCode, rateLimitedMessage } from '../../lib/errors/callable-error';
import { MEMBER_MESSAGES } from '../members/member-errors';
import { readOnlyText } from '../company/read-only-text';

export interface Noun {
  one: string;
  many: string;
  title: string;
  /** How many may exist, archived included. */
  max: number;
}

export const NOUNS: Record<ReferenceKind, Noun> = {
  category: {
    one: 'category',
    many: 'categories',
    title: 'Categories',
    max: MAX_REFERENCE_ENTRIES,
  },
  supplier: { one: 'supplier', many: 'suppliers', title: 'Suppliers', max: MAX_REFERENCE_ENTRIES },
  location: { one: 'location', many: 'locations', title: 'Locations', max: MAX_REFERENCE_ENTRIES },
};

export const FIELD_NOUN: Noun = {
  one: 'custom field',
  many: 'custom fields',
  title: 'Custom fields',
  max: MAX_CUSTOM_FIELDS,
};

export const CATALOG_MESSAGES = {
  managersOnly: 'Only managers can manage categories, suppliers, locations and custom fields.',
  readOnly: readOnlyText('trial', 'catalog'),
  loadFailed: "We couldn't load this list. Check your connection and reload the page.",
} as const;

/**
 * The message for a failed add, edit, archive, restore or delete (D-072, D-073, D-074, D-210). Never the code or
 * the server's wording. `name` is the name the manager typed or acted on.
 */
export function catalogActionMessage(
  error: unknown,
  kind: ReferenceKind | 'customField',
  name: string,
): string {
  const noun = kind === 'customField' ? FIELD_NOUN : NOUNS[kind];
  switch (callableErrorCode(error)) {
    case 'NAME_TAKEN':
      return `There's already a ${noun.one} called “${name}”. Choose another name.`;
    case 'NAME_TAKEN_ARCHIVED':
      return `An archived ${noun.one} already uses the name “${name}”. Restore it from Archived, or choose another name.`;
    case 'ENTRY_NOT_FOUND':
      return `That ${noun.one} no longer exists.`;
    case 'ENTRY_LIMIT_REACHED':
      return `You've reached the limit of ${String(noun.max)} ${noun.many}, archived ones included.`;
    case 'FIELD_LIMIT_REACHED':
      return `You can have up to ${String(MAX_ACTIVE_CUSTOM_FIELDS)} active custom fields. Archive one first.`;
    case 'FIELD_IN_USE':
      return `Some items have a value for “${name}”, so it can't be deleted. Archive it instead to hide it.`;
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
