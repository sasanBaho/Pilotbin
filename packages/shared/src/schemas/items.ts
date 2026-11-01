import { z } from 'zod';

import { unitCostMinorSchema } from '../money/money';
import { MAX_QUANTITY } from '../quantity/precision';
import { precisionSchema, requestIdSchema, unitLabelSchema } from './common';
import { boundedTextSchema } from './company-profile';
import { companyIdSchema } from './ids';
import {
  autoIdSchema,
  CUSTOM_TEXT_MAX,
  ITEM_NAME_MAX,
  MAX_CUSTOM_VALUES,
  multilineTextSchema,
  SKU_MAX,
} from './inventory';
import { orderLinkInputSchema } from './order-link';

/**
 * Item callables (Phase 3 slice 4, FR-INV-01..04, FR-INV-09, D-072, D-075). Quantity is set only
 * at creation (the initial movement); afterwards it changes only through the stock service.
 */

/** A unit from the company list, or a new one typed under "Other" (FR-INV-03a, D-049, D-071). */
export const unitChoiceSchema = z.union([
  z.strictObject({ label: unitLabelSchema }),
  z.strictObject({ other: z.strictObject({ label: unitLabelSchema, precision: precisionSchema }) }),
]);
export type UnitChoice = z.output<typeof unitChoiceSchema>;

/**
 * One custom value as a form sends it. A date travels as `{ date: epoch ms }` and is stored as a
 * Timestamp; the server checks every value against its field (D-074).
 */
export const customValueInputSchema = z.union([
  z.string().max(CUSTOM_TEXT_MAX),
  z.number().refine(Number.isFinite),
  z.boolean(),
  z.strictObject({ date: z.number().int().min(-8.64e15).max(8.64e15) }),
]);
export type CustomValueInput = z.output<typeof customValueInputSchema>;

export const customValuesInputSchema = z
  .record(autoIdSchema, customValueInputSchema)
  .refine((values) => Object.keys(values).length <= MAX_CUSTOM_VALUES, {
    error: 'Too many custom values.',
  });

const itemNameSchema = boundedTextSchema(1, ITEM_NAME_MAX);
const skuSchema = boundedTextSchema(1, SKU_MAX);
const descriptionSchema = multilineTextSchema(2000);
const threshold = z.number().min(0).max(MAX_QUANTITY);

export const newItemSchema = z.strictObject({
  name: itemNameSchema,
  sku: skuSchema.optional(),
  description: descriptionSchema.optional(),
  /** Where to order it (D-097): any member may set it on a new item. */
  orderLink: orderLinkInputSchema.optional(),
  categoryId: autoIdSchema.nullable(),
  supplierId: autoIdSchema.nullable(),
  locationId: autoIdSchema.nullable(),
  unit: unitChoiceSchema,
  precision: precisionSchema,
  /** The starting quantity: never negative (D-075). */
  quantity: z.number().min(0).max(MAX_QUANTITY),
  minQuantity: threshold.nullable(),
  /**
   * The unit cost in minor units (D-136): managers only, whatever the switches say. "Reorder up
   * to" is no longer taken (D-136 A2): the web stopped sending it, and the key is refused.
   */
  unitCost: unitCostMinorSchema.optional(),
  custom: customValuesInputSchema,
});
export type NewItem = z.output<typeof newItemSchema>;

/**
 * createItem. The item ID is derived from (company, acting user, requestId): a retry by the same
 * person returns the first item; anyone else's requestId names a different item (D-075).
 */
export const createItemInputSchema = z.strictObject({
  companyId: companyIdSchema,
  requestId: requestIdSchema,
  item: newItemSchema,
});
export type CreateItemInput = z.input<typeof createItemInputSchema>;

export const createItemResultSchema = z.strictObject({
  id: autoIdSchema,
  created: z.boolean(),
});
export type CreateItemResult = z.infer<typeof createItemResultSchema>;

/**
 * updateItem changes: optional fields are cleared with null. `custom` is the whole set of values
 * for active fields; archived fields' values are kept by the server (D-072). No quantity.
 */
export const itemChangesSchema = z
  .strictObject({
    name: itemNameSchema.optional(),
    sku: skuSchema.nullable().optional(),
    description: descriptionSchema.nullable().optional(),
    /** Changed or cleared by managers only, like every updateItem change (D-097). */
    orderLink: orderLinkInputSchema.nullable().optional(),
    categoryId: autoIdSchema.nullable().optional(),
    supplierId: autoIdSchema.nullable().optional(),
    locationId: autoIdSchema.nullable().optional(),
    unit: unitChoiceSchema.optional(),
    precision: precisionSchema.optional(),
    minQuantity: threshold.nullable().optional(),
    /** The unit cost (D-136): a number sets it, null clears it, missing leaves it. Managers only. */
    unitCost: unitCostMinorSchema.nullable().optional(),
    custom: customValuesInputSchema.optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, { error: 'Nothing to change.' });
export type ItemChanges = z.output<typeof itemChangesSchema>;

/**
 * updateItem (versioned like updateCompany, D-058). Changing the unit once stock has been
 * recorded in it needs `confirmUnitChange: true` (FR-INV-09, D-075).
 */
export const updateItemInputSchema = z.strictObject({
  companyId: companyIdSchema,
  id: autoIdSchema,
  expectedVersion: z.number().int().min(1),
  changes: itemChangesSchema,
  confirmUnitChange: z.literal(true).optional(),
});
export type UpdateItemInput = z.input<typeof updateItemInputSchema>;

export const updateItemResultSchema = z.strictObject({
  version: z.number().int().min(1),
  changed: z.boolean(),
});
export type UpdateItemResult = z.infer<typeof updateItemResultSchema>;

/** archiveItem and restoreItem. Repeating either is a no-op. */
export const itemTargetSchema = z.strictObject({ companyId: companyIdSchema, id: autoIdSchema });
export type ItemTarget = z.input<typeof itemTargetSchema>;

export const itemStatusResultSchema = z.strictObject({ changed: z.boolean() });
export type ItemStatusResult = z.infer<typeof itemStatusResultSchema>;
