import { callableErrorCode, rateLimitedMessage } from '../../lib/errors/callable-error';
import { EMPLOYEE_SWITCH_MESSAGES } from '../company/employee-access';
import { MEMBER_MESSAGES } from '../members/member-errors';

/**
 * The message for a refused item save (D-080): every code the item callables send, in plain
 * words, never the code itself. `sku` and `unit` are what the person typed.
 */
export function itemSaveMessage(error: unknown, { sku, unit }: { sku: string; unit: string }) {
  switch (callableErrorCode(error)) {
    case 'SKU_TAKEN':
      return `Another item already uses the SKU “${sku}”. Choose another SKU.`;
    case 'SKU_TAKEN_ARCHIVED':
      return `An archived item already uses the SKU “${sku}”. Restore that item, or choose another SKU.`;
    case 'PLAN_LIMIT_EXCEEDED':
      return "Your plan's item limit is reached. Archive an item you no longer use first.";
    case 'UNIT_LIMIT_REACHED':
      return `The company already has 100 units, so “${unit}” can't be added. Choose one from the list.`;
    case 'ENTRY_ARCHIVED':
      return 'A category, supplier or location you picked was archived meanwhile. Pick another.';
    case 'ENTRY_NOT_FOUND':
      return 'Something you picked no longer exists, or the item was removed. Reload and try again.';
    case 'STOCK_LEVELS_MANAGERS_ONLY':
      // Only an employee is ever refused this, when a manager turned the switch off (D-135).
      return EMPLOYEE_SWITCH_MESSAGES.levelsOff;
    case 'STALE_VERSION':
      return 'Someone else changed this item while you were editing. Close it and open it again.';
    case 'ITEM_ARCHIVED':
      return 'This item was archived meanwhile. Restore it before editing.';
    case 'PERMISSION_DENIED':
      return MEMBER_MESSAGES.denied;
    case 'ENTITLEMENT_READ_ONLY':
      return MEMBER_MESSAGES.readOnly;
    case 'ENTITLEMENT_BLOCKED':
      return MEMBER_MESSAGES.blocked;
    case 'RATE_LIMITED':
      return rateLimitedMessage(error);
    case 'INVALID_INPUT':
      return 'Some details aren’t valid. Check the fields and try again.';
    case 'UNAUTHENTICATED':
      return MEMBER_MESSAGES.signIn;
    default:
      return MEMBER_MESSAGES.retry;
  }
}

/** A refused "New category" (D-077). */
export function newCategoryMessage(error: unknown, name: string) {
  switch (callableErrorCode(error)) {
    case 'NAME_TAKEN':
      return `There's already a category called “${name}”. Pick it from the list.`;
    case 'NAME_TAKEN_ARCHIVED':
      return `An archived category already uses the name “${name}”. A manager can restore it.`;
    case 'ENTRY_LIMIT_REACHED':
      return 'The company has the most categories it can have.';
    default:
      return itemSaveMessage(error, { sku: '', unit: '' });
  }
}

/** An item that doesn't exist, or that this person can't see (the item page says the same). */
const ITEM_MISSING = "This item doesn't exist, or you can't see it.";

/** Messages for a refused archive or restore (the item page, and Delete on Items, D-119). */
export function itemStatusMessage(error: unknown): string {
  switch (callableErrorCode(error)) {
    case 'PLAN_LIMIT_EXCEEDED':
      return "Your plan's item limit is reached. Archive another item first.";
    case 'SKU_TAKEN':
      return 'Another item now uses this SKU. Change that item’s SKU first.';
    // Archiving an item on order (D-125).
    case 'ITEM_ON_ORDER':
      return 'This item is on order. Receive or cancel the order first.';
    case 'ENTRY_NOT_FOUND':
      return ITEM_MISSING;
    case 'PERMISSION_DENIED':
      return MEMBER_MESSAGES.denied;
    case 'ENTITLEMENT_READ_ONLY':
      return MEMBER_MESSAGES.readOnly;
    case 'ENTITLEMENT_BLOCKED':
      return MEMBER_MESSAGES.blocked;
    default:
      return MEMBER_MESSAGES.retry;
  }
}
