import {
  addQuantities,
  applyAdjustment,
  fitsPrecision,
  formatQuantity,
  MAX_QUANTITY,
  type AdjustStockInput,
  type AdjustStockResult,
  type Precision,
} from '@pilotbin/shared';

import { callableErrorCode, rateLimitedMessage } from '../../lib/errors/callable-error';
import { MEMBER_MESSAGES } from '../members/member-errors';

/**
 * The item page's stock dialogs (D-083, D-084): "Used", "Add stock" and "Set counted quantity".
 * Everything here is pure, so the component only wires it to the page.
 */
export type StockAction = 'used' | 'add' | 'count';

export const STOCK_TITLES: Record<StockAction, string> = {
  used: 'Used',
  add: 'Add stock',
  count: 'Set counted quantity',
};

export function amountLabel(action: StockAction, unit: string): string {
  if (action === 'used') return `How many ${unit} were used?`;
  if (action === 'add') return `How many ${unit} to add?`;
  return `How many ${unit} did you count?`;
}

/** A typed number, or undefined when empty, NaN when not a number. "2,5" is 2.5. */
export function parseAmount(text: string): number | undefined {
  const trimmed = text.trim().replace(',', '.');
  if (trimmed === '') return undefined;
  return /^\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}

/** The field's error, in plain words, or undefined when the amount can be sent. */
export function amountError(action: StockAction, text: string, precision: number) {
  const value = parseAmount(text);
  if (value === undefined) {
    return action === 'count' ? 'Enter the quantity you counted.' : 'Enter how many.';
  }
  if (Number.isNaN(value)) return 'Enter a number, like 2 or 1.5.';
  if (action !== 'count' && value === 0) return 'Enter more than 0.';
  if (value > MAX_QUANTITY) return 'That number is too large.';
  if (!fitsPrecision(value, precision as Precision)) {
    return precision === 0
      ? 'Use a whole number (this item has no decimals).'
      : `Use at most ${String(precision)} decimal${precision === 1 ? '' : 's'}.`;
  }
  return undefined;
}

/** The quantity the change would leave, for the live line; null while the amount is invalid. */
export function previewQuantity(
  action: StockAction,
  current: number,
  text: string,
  precision: number,
): number | null {
  if (amountError(action, text, precision) !== undefined) return null;
  const amount = parseAmount(text) ?? 0;
  const outcome = applyAdjustment(
    current,
    action === 'count'
      ? { mode: 'set', quantity: amount }
      : { mode: 'delta', delta: action === 'used' ? -amount : amount },
    precision as Precision,
    true,
  );
  return outcome.ok ? outcome.newQuantity : null;
}

const amountOf = (value: number, precision: number, unit: string) =>
  `${formatQuantity(value, precision)} ${unit}`;

/** "12 box → 10 box". */
export function previewLine(current: number, next: number, precision: number, unit: string) {
  return `${amountOf(current, precision, unit)} → ${amountOf(next, precision, unit)}`;
}

/**
 * The − and + steppers: one step of 1, exactly at the item's decimals, never below the field's
 * floor (1 for a change, 0 for a count). An empty or invalid field steps from 0.
 */
export function stepAmount(action: StockAction, text: string, by: 1 | -1, precision: number) {
  const p = precision as Precision;
  const value = parseAmount(text);
  const base = value === undefined || Number.isNaN(value) || !fitsPrecision(value, p) ? 0 : value;
  return String(Math.max(action === 'count' ? 0 : 1, addQuantities(base, by, p)));
}

/** What the dialog sends. A count carries the quantity it was opened at, unless "Save anyway". */
export function toChange(
  action: StockAction,
  text: string,
  expectedQuantity: number | null,
): Pick<AdjustStockInput, 'mode' | 'delta' | 'quantity' | 'expectedQuantity'> {
  const amount = parseAmount(text) ?? 0;
  if (action === 'count') {
    return {
      mode: 'set',
      quantity: amount,
      ...(expectedQuantity === null ? {} : { expectedQuantity }),
    };
  }
  return { mode: 'delta', delta: action === 'used' ? -amount : amount };
}

/** "Used 2 box. Now 10 box." — the notice after a save, announced to screen readers. */
export function resultNotice(
  action: StockAction,
  result: AdjustStockResult,
  precision: number,
  unit: string,
) {
  const now = amountOf(result.quantity, precision, unit);
  if (action === 'used') return `Used ${amountOf(-result.delta, precision, unit)}. Now ${now}.`;
  if (action === 'add') return `Added ${amountOf(result.delta, precision, unit)}. Now ${now}.`;
  return result.delta === 0
    ? `Counted ${now}. No change.`
    : `Counted ${amountOf(result.newQuantity, precision, unit)} (was ${amountOf(result.previousQuantity, precision, unit)}). Now ${now}.`;
}

export const STOCK_MESSAGES = {
  readOnly: 'Your trial has ended, so stock changes are turned off. You can still view the item.',
  changed: (name: string, amount: string) =>
    `The stock of “${name}” changed while you were counting. Count again from the new quantity, or save ${amount} anyway.`,
  refreshFailed: "We couldn't load the latest quantity. Check your connection and try again.",
} as const;

/** A refused save, in plain words. QUANTITY_CHANGED has its own step and never gets here. */
export function adjustMessage(error: unknown, name: string): string {
  switch (callableErrorCode(error)) {
    case 'NEGATIVE_STOCK_NOT_ALLOWED':
      return `There isn't that much “${name}” in stock: this would take it below 0. Check the amount, or set the counted quantity instead.`;
    case 'RATE_LIMITED':
      return rateLimitedMessage(error);
    case 'ITEM_ARCHIVED':
      return 'This item was archived meanwhile, so its stock can’t change. A manager can restore it.';
    case 'ENTRY_NOT_FOUND':
      return "This item doesn't exist any more.";
    case 'INVALID_INPUT':
      return 'Check the number and try again.';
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
