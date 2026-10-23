import { addQuantities, fitsPrecision, MAX_QUANTITY, type Precision } from '../quantity/precision';

/**
 * Stock rules (FR-STK, FR-LOW-01, FR-LOW-04, D-083), shared by `adjustStock` and the item screens.
 *
 * - **Low stock:** a minimum is set and the quantity is at or below it. With no minimum an item
 *   is never low, so it never emits a low-stock event.
 * - **Out of stock:** the quantity is 0 or below, minimum or not.
 * - **The low-stock event:** only on the step from not low to low, and only from a stock change.
 */
export function isLowStock(quantity: number, minQuantity: number | null): boolean {
  return minQuantity !== null && quantity <= minQuantity;
}

export function isOutOfStock(quantity: number): boolean {
  return quantity <= 0;
}

/** Whether a stock change from `before` to `after` makes the item low (one event, FR-LOW-04). */
export function becomesLow(before: number, after: number, minQuantity: number | null): boolean {
  return !isLowStock(before, minQuantity) && isLowStock(after, minQuantity);
}

/** What a person asked for: a change ("used 2" is −2) or a count. */
export type Adjustment = { mode: 'delta'; delta: number } | { mode: 'set'; quantity: number };

export type AdjustmentOutcome =
  | { ok: true; newQuantity: number; delta: number }
  | { ok: false; reason: 'precision' | 'too_large' | 'negative' };

/**
 * The new quantity, exactly, at the item's precision (D-007): a change is added through scaled
 * integers; a count replaces the quantity, and its delta is what it differs by (0 for a count
 * that matches). Without "allow negative stock" (FR-STK-05) a result below 0 that is also lower
 * than before is refused; raising a quantity that is still negative is allowed. A count is
 * never negative (the input schema refuses it).
 */
export function applyAdjustment(
  current: number,
  adjustment: Adjustment,
  precision: Precision,
  allowNegative: boolean,
): AdjustmentOutcome {
  const asked = adjustment.mode === 'delta' ? adjustment.delta : adjustment.quantity;
  if (!fitsPrecision(asked, precision) || !fitsPrecision(current, precision)) {
    return { ok: false, reason: 'precision' };
  }
  const newQuantity =
    adjustment.mode === 'delta'
      ? addQuantities(current, adjustment.delta, precision)
      : adjustment.quantity;
  if (Math.abs(newQuantity) > MAX_QUANTITY) return { ok: false, reason: 'too_large' };
  if (!allowNegative && newQuantity < 0 && newQuantity < current) {
    return { ok: false, reason: 'negative' };
  }
  const delta =
    adjustment.mode === 'delta'
      ? adjustment.delta
      : addQuantities(newQuantity, -current, precision);
  return { ok: true, newQuantity, delta };
}
