import { z } from 'zod';

import { currencySchema, unitCostMinorSchema } from '../money/money';
import { timestampSchema, uidSchema } from './common';

/**
 * An item's unit cost (D-136): `companies/{cid}/itemCosts/{itemId}`, the item's own ID; one only
 * when the item has a cost (clearing it deletes the document). Manager-only, through a rule:
 * employees read it only while the company's "See item costs" is on. It carries no currency: it
 * is shown in the company's current one, never converted.
 */
export const itemCostDocSchema = z.strictObject({
  unitCostMinor: unitCostMinorSchema,
  updatedAt: timestampSchema,
  updatedBy: uidSchema,
  version: z.number().int().min(1),
});
export type ItemCostDoc = z.infer<typeof itemCostDocSchema>;

/** At most this many cost changes per item; the next is refused (COST_HISTORY_FULL). */
export const ITEM_COST_HISTORY_MAX = 500;

/** History entry IDs: zero-padded change numbers, so ID order is write order ("0001"). */
export const ITEM_COST_HISTORY_ID = /^\d{4}$/;
export const itemCostHistoryId = (n: number) => String(n).padStart(4, '0');

/**
 * `itemCosts/{itemId}/costHistory/{entryId}`: append-only, one per change (managers only). (Not
 * `history`: collection names are unique across the app, D-109.) The cost
 * as it became (null when removed) and the company's currency at that moment, so Part B can price
 * past changes at the cost in force then (D-136 §11).
 */
export const itemCostHistoryDocSchema = z.strictObject({
  unitCostMinor: unitCostMinorSchema.nullable(),
  currency: currencySchema,
  at: timestampSchema,
  by: uidSchema,
});
export type ItemCostHistoryDoc = z.infer<typeof itemCostHistoryDocSchema>;
