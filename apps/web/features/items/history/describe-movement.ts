import { formatQuantity, type StockMovementDoc } from '@pilotbin/shared';

/**
 * A stock movement as a History sentence (D-083, D-085, D-087), in the style of the Activity page:
 * the person first (bold), then what happened. Built from the movement's own snapshots (item
 * name, unit), so a later rename or unit change never rewrites the past.
 */
export interface DescribedMovement {
  actor: string;
  text: string;
}

/** Quantities are shown with up to 3 decimals (the most any item has), no trailing zeros. */
const qty = (value: number) => formatQuantity(value, 3);

export function describeMovement(m: StockMovementDoc): DescribedMovement {
  const actor = m.performedByName.trim() === '' ? 'Someone' : m.performedByName;
  const item = `“${m.itemName}”`;
  const amount = (value: number) => `${qty(Math.abs(value))} ${m.unit}`;
  const range = `(${qty(m.previousQuantity)} → ${qty(m.newQuantity)})`;
  if (m.source.type === 'initial') {
    return { actor, text: `added the item ${item} (${qty(m.newQuantity)} ${m.unit})` };
  }
  // A change, or a count from the Update dialog (D-087), reads by its direction. A count with no
  // difference is a confirmation.
  if (m.source.type === 'manual') {
    if (m.delta < 0) return { actor, text: `used ${amount(m.delta)} of ${item} ${range}` };
    if (m.delta > 0) return { actor, text: `added ${amount(m.delta)} to ${item} ${range}` };
    return { actor, text: `confirmed ${item}: ${amount(m.newQuantity)}` };
  }
  // Deliveries, imports and corrections have no writers yet (Phases 4d, 6, 7).
  return { actor, text: `changed the stock of ${item} ${range}` };
}
