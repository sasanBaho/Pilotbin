import { z } from 'zod';

import { MAX_QUANTITY } from '../quantity/precision';
import { requestIdSchema } from './common';
import { companyIdSchema } from './ids';
import { autoIdSchema } from './inventory';
import { movementNoteSchema } from './movements';

const quantityInput = z.number().min(-MAX_QUANTITY).max(MAX_QUANTITY);

/**
 * adjustStock (FR-STK-01..06, D-083): every member, on an active item. One request ID per
 * submission: a retry returns the movement it made (`applied: false`) and changes nothing.
 * One object (the callable wrapper needs `companyId` on an object schema):
 * - `mode: 'delta'` with `delta`: "Used 2" is −2, "Add stock 5" is +5. It applies to whatever
 *   the quantity is now. Never 0.
 * - `mode: 'set'` with `quantity` (≥ 0): "Counted 14". `expectedQuantity` is the quantity shown
 *   when counting began: if it changed, the count is refused (QUANTITY_CHANGED) unless sent
 *   again without it ("Save anyway").
 */
export const adjustStockInputSchema = z
  .strictObject({
    companyId: companyIdSchema,
    itemId: autoIdSchema,
    requestId: requestIdSchema,
    mode: z.enum(['delta', 'set']),
    delta: quantityInput.optional(),
    quantity: z.number().min(0).max(MAX_QUANTITY).optional(),
    expectedQuantity: quantityInput.optional(),
    /** Optional, stored only on the movement (D-086). The dialog leaves a blank note out. */
    note: movementNoteSchema.optional(),
  })
  .refine(
    (input) =>
      input.mode === 'delta'
        ? input.delta !== undefined &&
          input.delta !== 0 &&
          input.quantity === undefined &&
          input.expectedQuantity === undefined
        : input.quantity !== undefined && input.delta === undefined,
    { error: 'A change needs a non-zero delta; a count needs a quantity.' },
  );
export type AdjustStockInput = z.input<typeof adjustStockInputSchema>;

/** The movement (new or, on a retry, the one made before) and the item as it is now. */
export const adjustStockResultSchema = z.strictObject({
  movementId: z.string().regex(/^mv_[A-Za-z0-9]{20}$/),
  applied: z.boolean(),
  previousQuantity: quantityInput,
  newQuantity: quantityInput,
  delta: quantityInput,
  quantity: quantityInput,
  lowStock: z.boolean(),
});
export type AdjustStockResult = z.infer<typeof adjustStockResultSchema>;

/**
 * correctMovement (D-091): managers only. `intendedDelta` is the change that should have been
 * recorded ("used 3" is −3; 0 undoes the movement; for the initial movement, the starting
 * quantity it should have had). The correction applies the difference to the quantity now. The
 * note is required: a correction changes someone else's record.
 */
export const correctMovementInputSchema = z.strictObject({
  companyId: companyIdSchema,
  movementId: z.string().regex(/^(mv_|init_)[A-Za-z0-9]{20}$/),
  requestId: requestIdSchema,
  intendedDelta: quantityInput,
  note: movementNoteSchema,
});
export type CorrectMovementInput = z.input<typeof correctMovementInputSchema>;

export const correctMovementResultSchema = adjustStockResultSchema.extend({
  movementId: z.string().regex(/^corr_(mv_|init_)[A-Za-z0-9]{20}$/),
});
export type CorrectMovementResult = z.infer<typeof correctMovementResultSchema>;
