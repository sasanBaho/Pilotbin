import { formatQuantity, type StockMovementDoc } from '@pilotbin/shared';

import { formatDateTime } from '../../../lib/format/dates';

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

/** For a correction: the movement it corrects, when History has it loaded, and when that was. */
export interface DescribeOptions {
  original?: { movement: StockMovementDoc; at: number } | undefined;
  timeZone?: string | null;
}

export function describeMovement(
  m: StockMovementDoc,
  options: DescribeOptions = {},
): DescribedMovement {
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
  if (m.source.type === 'correction') {
    const signedChange = `${m.delta > 0 ? '+' : '−'}${amount(m.delta)}`;
    const effect = `(${signedChange}, ${qty(m.previousQuantity)} → ${qty(m.newQuantity)})`;
    const original = options.original;
    if (original === undefined) {
      return { actor, text: `corrected an earlier change to ${item} ${effect}` };
    }
    const o = original.movement;
    const intended = o.delta + m.delta;
    if (o.source.type === 'initial') {
      return {
        actor,
        text: `corrected the starting quantity of ${item}: ${amount(o.newQuantity)} → ${amount(intended)} ${effect}`,
      };
    }
    const phrase = (d: number) =>
      d < 0 ? `used ${amount(d)}` : d > 0 ? `added ${amount(d)}` : 'no change';
    const who = o.performedByName.trim() === '' ? 'someone' : `${o.performedByName}’s`;
    const when = formatDateTime(original.at, options.timeZone ?? null);
    return {
      actor,
      text: `corrected ${who === 'someone' ? 'a' : who} change from ${when}: ${phrase(o.delta)} → ${phrase(intended)} ${effect}`,
    };
  }
  // Deliveries and imports have no writers yet (Phases 6, 7).
  return { actor, text: `changed the stock of ${item} ${range}` };
}
