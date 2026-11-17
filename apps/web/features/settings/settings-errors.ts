import { callableErrorCode, rateLimitedMessage } from '../../lib/errors/callable-error';
import { MEMBER_MESSAGES } from '../members/member-errors';
import { readOnlyText } from '../company/read-only-text';

export const SETTINGS_MESSAGES = {
  /** Leaving Settings with unsaved edits (owner, 2026-11-16). */
  leaveUnsaved: 'You have unsaved changes in Settings. Leave without saving them?',
  /** For screen readers, after a section's name in the menu. */
  unsavedTab: 'unsaved changes',
  /** D-200: beside Save in the Company card, for a Premium company with a free place. */
  createCompany: 'Create a company',
  managersOnly: 'Only managers can change company settings.',
  readOnly: readOnlyText('trial', 'settings'),
  unchanged: 'No changes to save.',
  saved: 'Saved.',
  /** A card's bar (D-158). */
  unsaved: 'Unsaved changes',
  saving: 'Saving…',
  allSaved: 'All saved',
  conflict: 'Another manager changed this while you were editing.',
  loadFailed: "We couldn't load the settings. Check your connection and reload the page.",
} as const;

/**
 * The message for a failed save (D-068 §5). Never the code or the server's wording.
 * STALE_VERSION never gets here: saveWithRebase turns it into a rebase or a conflict.
 */
export function settingsSaveMessage(error: unknown): string {
  switch (callableErrorCode(error)) {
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
