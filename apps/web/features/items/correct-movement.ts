import {
  addQuantities,
  fitsPrecision,
  formatQuantity,
  MAX_QUANTITY,
  type Precision,
  type StockMovementDoc,
} from '@pilotbin/shared';

import { callableErrorCode, rateLimitedMessage } from '../../lib/errors/callable-error';
import { MEMBER_MESSAGES } from '../members/member-errors';
import { parseAmount } from './stock-adjust';

/**
 * The History "Correct" dialog (D-091), managers only: "what should this change have been?".
 * A manual change or count is corrected to "used N" or "added N" (0 undoes it); the initial
 * movement to the starting quantity it should have had. Everything here is pure.
 */
export type Direction = 'used' | 'added';

export const isCorrectable = (m: StockMovementDoc) =>
  m.source.type === 'manual' || m.source.type === 'initial';

/** What the dialog starts from: the change as it was recorded. */
export function recorded(m: StockMovementDoc): { direction: Direction; amount: number } {
  return m.delta < 0
    ? { direction: 'used', amount: -m.delta }
    : { direction: 'added', amount: m.delta };
}

export function amountError(text: string, precision: number): string | undefined {
  const value = parseAmount(text);
  if (value === undefined) return 'Enter the amount.';
  if (Number.isNaN(value)) return 'Enter a number, like 3 or 1.5.';
  if (value > MAX_QUANTITY) return 'That number is too large.';
  if (!fitsPrecision(value, precision as Precision)) {
    return precision === 0
      ? 'Use a whole number (this item has no decimals).'
      : `Use at most ${String(precision)} decimal${precision === 1 ? '' : 's'}.`;
  }
  return undefined;
}

/** The change that should have been recorded, as correctMovement takes it. */
export function intendedDelta(m: StockMovementDoc, direction: Direction, amount: number): number {
  if (m.source.type === 'initial') return amount; // the starting quantity, from 0
  return direction === 'used' ? -amount : amount;
}

/** What the correction adds to the quantity now: intended minus recorded. */
export function correctionChange(m: StockMovementDoc, intended: number, precision: number) {
  return addQuantities(intended, -m.delta, precision as Precision);
}

const signed = (value: number, precision: number) =>
  `${value > 0 ? '+' : '−'}${formatQuantity(Math.abs(value), precision)}`;

/** "Correction: +2 box, 7 → 9 box", or what to do when nothing would change. */
export function correctionLine(
  change: number,
  now: number,
  precision: number,
  unit: string,
): string {
  if (change === 0) return 'That’s what was recorded: nothing to correct.';
  const after = addQuantities(now, change, precision as Precision);
  return `Correction: ${signed(change, precision)} ${unit}, ${formatQuantity(now, precision)} → ${formatQuantity(after, precision)} ${unit}`;
}

export function noteError(note: string): string | undefined {
  return note.trim() === '' ? 'Say why you’re correcting it.' : undefined;
}

export const CORRECT_MESSAGES = {
  saved: (now: string) => `Correction saved. Now ${now}.`,
} as const;

/** A refused correction, in plain words. */
export function correctMessage(error: unknown, name: string): string {
  switch (callableErrorCode(error)) {
    case 'ALREADY_CORRECTED':
      return 'This change has already been corrected. Reload the page to see the correction.';
    case 'MOVEMENT_NOT_CORRECTABLE':
      return 'This kind of change can’t be corrected here.';
    case 'DELIVERY_NOT_CORRECTABLE':
      return 'Deliveries can’t be corrected; use Update to fix the quantity.';
    case 'NEGATIVE_STOCK_NOT_ALLOWED':
      return `This correction would take “${name}” below 0. Check the amount.`;
    case 'ITEM_ARCHIVED':
      return 'This item was archived meanwhile, so its stock can’t change. Restore it first.';
    case 'ENTRY_NOT_FOUND':
      return "This change or its item doesn't exist any more.";
    case 'RATE_LIMITED':
      return rateLimitedMessage(error);
    case 'INVALID_INPUT':
      return 'Check the amount and the note, and try again.';
    case 'PERMISSION_DENIED':
      return MEMBER_MESSAGES.denied;
    case 'ENTITLEMENT_READ_ONLY':
      return MEMBER_MESSAGES.readOnly;
    case 'ENTITLEMENT_BLOCKED':
      return MEMBER_MESSAGES.blocked;
    case 'UNAUTHENTICATED':
      return MEMBER_MESSAGES.signIn;
    default:
      return MEMBER_MESSAGES.retry;
  }
}
