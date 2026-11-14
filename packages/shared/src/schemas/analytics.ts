import { z } from 'zod';

import { currencySchema, unitCostMinorSchema } from '../money/money';
import { MAX_QUANTITY } from '../quantity/precision';
import { timestampSchema, unitLabelSchema } from './common';
import { autoIdSchema } from './inventory';

/**
 * Usage analytics (D-136 Part B, D-195 v1), managers only, written only by the server in the
 * stock transactions (`adjustStock`, `receiveItem`, `correctMovement`) and by the backfill.
 */

/** "YYYY-MM": a month in the company's time zone. */
export const usageMonthKeySchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
/** "DD": a day of that month. */
export const usageDayKeySchema = z.string().regex(/^(0[1-9]|[12]\d|3[01])$/);

const amount = z
  .number()
  .refine((value) => Number.isFinite(value) && Math.abs(value) <= MAX_QUANTITY * 1000, {
    error: 'Expected an amount.',
  });
/** Minor units (cents). A correction can make one negative; never past a safe integer. */
const minor = z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);

/**
 * `companies/{cid}/movementCosts/{movementId}` (the movement's own ID): the unit cost in force when
 * the stock changed, and what the change cost. Kept out of the movement, which every member reads.
 * Not written for imports or the starting quantity (D-101: they count in neither).
 */
export const movementCostDocSchema = z.strictObject({
  itemId: autoIdSchema,
  /** The movement's `usage.at` (a correction's: its original's). */
  at: timestampSchema,
  /** Null: the item had no unit cost then; the units count as unpriced. */
  unitCostMinor: unitCostMinorSchema.nullable(),
  currency: currencySchema.nullable(),
  usedCostMinor: minor,
  receivedCostMinor: minor,
});
export type MovementCostDoc = z.infer<typeof movementCostDocSchema>;

/**
 * `companies/{cid}/usageMonths/{itemId}_{YYYY-MM}`: an item's usage and cost in one month of the
 * company's zone. Written whole (never incremented) from `nextUsageMonth`.
 */
export const usageMonthDocSchema = z
  .strictObject({
    itemId: autoIdSchema,
    month: usageMonthKeySchema,
    currency: currencySchema,
    unit: unitLabelSchema,
    mixedUnits: z.boolean(),
    used: amount,
    received: amount,
    usedCostMinor: minor,
    receivedCostMinor: minor,
    usedUnpriced: amount,
    days: z.record(usageDayKeySchema, z.strictObject({ used: amount, usedCostMinor: minor })),
    updatedAt: timestampSchema,
  })
  .refine((doc) => Object.keys(doc.days).length <= 31, { error: 'At most 31 days in a month.' });
export type UsageMonthDoc = z.infer<typeof usageMonthDocSchema>;
