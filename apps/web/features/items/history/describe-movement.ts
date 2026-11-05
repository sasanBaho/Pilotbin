import { formatQuantity, type StockMovementDoc } from '@pilotbin/shared';

import { formatDateTime } from '../../../lib/format/dates';

/**
 * A stock movement as a History sentence (D-083, D-085, D-087), in the style of the Activity page:
 * the person first (bold), then what happened. Built from the movement's own snapshots (item
 * name, unit), so a later rename or unit change never rewrites the past. The numbers (the change
 * and where it left the stock) are in the stock line under it (D-100), not repeated here.
 */
export interface DescribedMovement {
  actor: string;
  text: string;
}

/** Quantities are shown with up to 3 decimals (the most any item has), no trailing zeros. */
const qty = (value: number) => formatQuantity(value, 3);

/** For a correction: the movement it corrects, when History has it loaded, and when that was. */
export interface DescribeOptions {
  /**
   * An import movement that created the item (written at the item's own `createdAt`, from 0):
   * "set the starting stock of “Gloves” to 30 box by import" (the owner's staging test).
   */
  startsItem?: boolean;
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
  if (m.source.type === 'initial') return { actor, text: `added the item ${item}` };
  // A change, or a count from the Update dialog (D-087: every Update is sent as a count), reads by
  // its direction. A count with no difference is a confirmation.
  if (m.source.type === 'manual') {
    // An answer to a confirm request (D-109): its movement says so (`confirm.requestId`). Only
    // manual changes answer; corrections never do, so they keep their own words below.
    if (m.confirm !== undefined) {
      return m.delta === 0
        ? { actor, text: `confirmed ${amount(m.newQuantity)}` }
        : {
            actor,
            text: `counted ${amount(m.newQuantity)} (was ${qty(m.previousQuantity)})`,
          };
    }
    if (m.delta < 0) return { actor, text: `used ${amount(m.delta)} of ${item}` };
    if (m.delta > 0) return { actor, text: `added ${amount(m.delta)} to ${item}` };
    return { actor, text: `confirmed ${item}: ${amount(m.newQuantity)}` };
  }
  if (m.source.type === 'correction') {
    const original = options.original;
    if (original === undefined) {
      return { actor, text: `corrected an earlier change to ${item}` };
    }
    const o = original.movement;
    const intended = o.delta + m.delta;
    if (o.source.type === 'initial') {
      return {
        actor,
        text: `corrected the starting quantity of ${item}: ${amount(o.newQuantity)} → ${amount(intended)}`,
      };
    }
    const phrase = (d: number) =>
      d < 0 ? `used ${amount(d)}` : d > 0 ? `added ${amount(d)}` : 'no change';
    const who = o.performedByName.trim() === '' ? 'someone' : `${o.performedByName}’s`;
    const when = formatDateTime(original.at, options.timeZone ?? null);
    return {
      actor,
      text: `corrected ${who === 'someone' ? 'a' : who} change from ${when}: ${phrase(o.delta)} → ${phrase(intended)}`,
    };
  }
  // A delivery for an order (D-125, D-128); never correctable, so History offers no Correct.
  if (m.source.type === 'delivery') {
    return { actor, text: `received a delivery of ${amount(m.delta)} of ${item}` };
  }
  // What is left is an import (D-153, D-159 §10): the new item's starting stock, or "Replace" or
  // "Add" as the manager chose; never correctable.
  if (options.startsItem === true) {
    return {
      actor,
      text: `set the starting stock of ${item} to ${amount(m.newQuantity)} by import`,
    };
  }
  return m.mode === 'delta'
    ? { actor, text: `added ${amount(m.delta)} to ${item} by import` }
    : { actor, text: `replaced the stock of ${item} by import` };
}

/**
 * The stock line under a stock row (D-100; the owner's 6b review: the old quantity, not the
 * change): "15 → 12 box", "12 → 17 box". The change is the row's chip (`changeChip`, as on
 * Home). "No change, 15 box" for a confirmation; "Started at 12 box" for the starting quantity. (Every Update is sent as a count, D-087, so the mode says
 * nothing about whether someone counted: it isn't shown.)
 */
export function stockLine(m: StockMovementDoc, options: { startsItem?: boolean } = {}): string {
  const unit = m.unit;
  if (m.source.type === 'initial' || options.startsItem === true) {
    return `Started at ${qty(m.newQuantity)} ${unit}`;
  }
  if (m.delta === 0) return `No change, ${qty(m.newQuantity)} ${unit}`;
  return `${qty(m.previousQuantity)} → ${qty(m.newQuantity)} ${unit}`;
}
