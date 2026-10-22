import { z } from 'zod';

import { MAX_QUANTITY } from '../quantity/precision';
import { requestIdSchema, timestampSchema, uidSchema, unitLabelSchema } from './common';
import { autoIdSchema } from './inventory';

/**
 * companies/{cid}/stockMovements/{id} — DATABASE_SCHEMA §3.11, D-075. Immutable: server
 * create-only, no update or delete path (D-008). This is the full Phase 4 shape; slice 4 writes
 * only the `initial` movement, a valid instance of it, so Phase 4 adds writers, not fields.
 * There is no `reason` field (D-025).
 */
export const MOVEMENT_SOURCE_TYPES = [
  'manual',
  'delivery',
  'import',
  'initial',
  'correction',
] as const;
export type MovementSourceType = (typeof MOVEMENT_SOURCE_TYPES)[number];

const movementQuantity = z
  .number()
  .refine((value) => Number.isFinite(value) && Math.abs(value) <= MAX_QUANTITY, {
    error: 'Expected a quantity.',
  });

export const stockMovementDocSchema = z
  .strictObject({
    itemId: autoIdSchema,
    /** Snapshots at the time of the movement. */
    itemName: z.string().min(1).max(120),
    unit: unitLabelSchema,
    previousQuantity: movementQuantity,
    newQuantity: movementQuantity,
    delta: movementQuantity,
    source: z.strictObject({
      type: z.enum(MOVEMENT_SOURCE_TYPES),
      /** Purchase request (delivery), import job (import) or corrected movement (correction). */
      refId: z.string().min(1).max(128).optional(),
    }),
    /** How a person entered a manual movement. */
    mode: z.enum(['delta', 'set']).optional(),
    performedBy: uidSchema,
    performedByName: z.string().max(80),
    requestId: requestIdSchema,
    correctsMovementId: z.string().min(1).max(128).optional(),
    createdAt: timestampSchema,
  })
  .refine((m) => Math.abs(m.previousQuantity + m.delta - m.newQuantity) < 1e-6, {
    error: 'newQuantity must be previousQuantity + delta.',
  })
  .refine(
    (m) =>
      m.source.type !== 'initial' ||
      (m.previousQuantity === 0 && m.source.refId === undefined && m.mode === undefined),
    { error: 'An initial movement starts from 0 and has no reference or mode.' },
  );
export type StockMovementDoc = z.infer<typeof stockMovementDocSchema>;

/** The one initial movement of an item: a deterministic ID, so a retried create can't add two. */
export const initialMovementId = (itemId: string) => `init_${itemId}`;
