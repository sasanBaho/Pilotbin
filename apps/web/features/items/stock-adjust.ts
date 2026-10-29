import {
  addQuantities,
  fitsPrecision,
  formatQuantity,
  MAX_QUANTITY,
  MOVEMENT_NOTE_MAX,
  type AdjustStockInput,
  type AdjustStockResult,
  type Precision,
} from '@pilotbin/shared';

import { callableErrorCode, rateLimitedMessage } from '../../lib/errors/callable-error';
import { MEMBER_MESSAGES } from '../members/member-errors';
import { readOnlyText } from '../company/read-only-text';

/**
 * The item page's "Update" dialog (D-087): one Quantity field, prefilled with the quantity now.
 * The direction of the change names it ("Used", "Added", or a confirmation when unchanged), and
 * it is always sent as a count with the quantity the dialog opened at. Everything here is pure.
 */
export type Change = Pick<
  AdjustStockInput,
  'mode' | 'delta' | 'quantity' | 'expectedQuantity' | 'note'
>;

/** A typed number, or undefined when empty, NaN when not a number. "2,5" is 2.5. */
export function parseAmount(text: string): number | undefined {
  const trimmed = text.trim().replace(',', '.');
  if (trimmed === '') return undefined;
  return /^\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}

/** The Quantity field's error, in plain words, or undefined when it can be sent. */
export function quantityError(text: string, precision: number): string | undefined {
  const value = parseAmount(text);
  if (value === undefined) return 'Enter the quantity.';
  if (Number.isNaN(value)) return 'Enter a number, like 12 or 3.5.';
  if (value > MAX_QUANTITY) return 'That number is too large.';
  if (!fitsPrecision(value, precision as Precision)) {
    return precision === 0
      ? 'Use a whole number (this item has no decimals).'
      : `Use at most ${String(precision)} decimal${precision === 1 ? '' : 's'}.`;
  }
  return undefined;
}

/** The typed quantity, when it can be sent. */
export function typedQuantity(text: string, precision: number): number | null {
  return quantityError(text, precision) === undefined ? (parseAmount(text) ?? null) : null;
}

const amountOf = (value: number, precision: number, unit: string) =>
  `${formatQuantity(value, precision)} ${unit}`;

/** The difference, exactly, at the item's decimals. */
export function difference(from: number, to: number, precision: number): number {
  return addQuantities(to, -from, precision as Precision);
}

/** `quantity` plus a change, exactly, at the item's decimals. */
export function shifted(quantity: number, change: number, precision: number): number {
  return addQuantities(quantity, change, precision as Precision);
}

/** "Used 1 box: 12 → 11 box", "Added 3 box: 12 → 15 box", "Confirm quantity 12 box". */
export function changeLine(from: number, to: number, precision: number, unit: string): string {
  const d = difference(from, to, precision);
  const range = `${formatQuantity(from, precision)} → ${amountOf(to, precision, unit)}`;
  if (d < 0) return `Used ${amountOf(-d, precision, unit)}: ${range}`;
  if (d > 0) return `Added ${amountOf(d, precision, unit)}: ${range}`;
  return `Confirm quantity ${amountOf(to, precision, unit)}`;
}

/** The Save button says "Confirm" when the quantity is unchanged. */
export const saveLabel = (from: number, to: number | null) =>
  to !== null && to === from ? 'Confirm' : 'Save';

/** The − and + steppers: one step of 1, exactly, never below 0. Invalid text steps from 0. */
export function stepQuantity(text: string, by: 1 | -1, precision: number) {
  const p = precision as Precision;
  const value = parseAmount(text);
  const base = value === undefined || Number.isNaN(value) || !fitsPrecision(value, p) ? 0 : value;
  return String(Math.max(0, addQuantities(base, by, p)));
}

/** A blank note is no note. */
const noteOf = (note: string) => (note.trim() === '' ? {} : { note: note.trim() });

/** What Save sends: always a count, with the quantity the dialog opened at. */
export function toCount(quantity: number, openedAt: number, note: string): Change {
  return { mode: 'set', quantity, expectedQuantity: openedAt, ...noteOf(note) };
}

/** "Keep my total": the same count, without the quantity it opened at. */
export function toKeepTotal(quantity: number, note: string): Change {
  return { mode: 'set', quantity, ...noteOf(note) };
}

/** "Apply my change to the new quantity": the same difference, as a change. */
export function toApplyChange(change: number, note: string): Change {
  return { mode: 'delta', delta: change, ...noteOf(note) };
}

/** "Used 2 box. Now 10 box." — the notice after a save, from what the server did. */
export function resultNotice(result: AdjustStockResult, precision: number, unit: string) {
  const now = amountOf(result.quantity, precision, unit);
  if (result.delta < 0) return `Used ${amountOf(-result.delta, precision, unit)}. Now ${now}.`;
  if (result.delta > 0) return `Added ${amountOf(result.delta, precision, unit)}. Now ${now}.`;
  return `Confirmed ${now}.`;
}

export const NOTE_MAX = MOVEMENT_NOTE_MAX;
/** Under the note field: who will read it (D-086). */
export const NOTE_HINT = 'Visible to your team in History';
export const noteCounter = (note: string) => `${String(note.length)}/${String(NOTE_MAX)}`;

export const STOCK_MESSAGES = {
  readOnly: readOnlyText('trial', 'stock'),
  changed: (name: string, now: string) =>
    `The stock of “${name}” changed to ${now} while you were updating it.`,
  refreshFailed: "We couldn't load the latest quantity. Check your connection and try again.",
} as const;

/** A refused save, in plain words. QUANTITY_CHANGED has its own step and never gets here. */
export function adjustMessage(error: unknown, name: string): string {
  switch (callableErrorCode(error)) {
    case 'NEGATIVE_STOCK_NOT_ALLOWED':
      return `There isn't that much “${name}” in stock: this would take it below 0. Check the quantity and try again.`;
    case 'RATE_LIMITED':
      return rateLimitedMessage(error);
    case 'ITEM_ARCHIVED':
      return 'This item was archived meanwhile, so its stock can’t change. A manager can restore it.';
    case 'ENTRY_NOT_FOUND':
      return "This item doesn't exist any more.";
    case 'INVALID_INPUT':
      return 'Check the quantity and the note, and try again.';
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
