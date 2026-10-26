import { z } from 'zod';

import { MAX_QUANTITY } from '../quantity/precision';
import { movementUsageSchema } from '../inventory/usage';
import { requestIdSchema, timestampSchema, uidSchema, unitLabelSchema } from './common';
import { boundedTextSchema } from './company-profile';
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

/** A note on a stock change (D-086): plain single-line text, at most 200 characters. */
export const MOVEMENT_NOTE_MAX = 200;
export const movementNoteSchema = boundedTextSchema(1, MOVEMENT_NOTE_MAX);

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
    /**
     * What the person wrote (D-086). Stored only here: never in audit entries, Activity, events
     * or logs. Shown as plain text in History to everyone who can read movements.
     */
    note: movementNoteSchema.optional(),
    /**
     * Usage amounts (D-101): on every movement created since usage was introduced, all four,
     * with explicit zeros (createMovement refuses one without them); absent on older ones.
     */
    usage: movementUsageSchema.optional(),
    /**
     * This stock change answered a "please confirm quantity" request (D-093, D-109): an Update
     * save, so a manual movement. History labels it "Confirmed" or "Counted … (was …)".
     */
    confirm: z.strictObject({ requestId: autoIdSchema }).optional(),
    createdAt: timestampSchema,
  })
  .refine((m) => Math.abs(m.previousQuantity + m.delta - m.newQuantity) < 1e-6, {
    error: 'newQuantity must be previousQuantity + delta.',
  })
  .refine(
    (m) =>
      m.source.type === 'correction'
        ? m.correctsMovementId !== undefined && m.source.refId === m.correctsMovementId
        : m.correctsMovementId === undefined,
    { error: 'A correction names the movement it corrects, in both places (D-091).' },
  )
  .refine((m) => m.confirm === undefined || m.source.type === 'manual', {
    error: 'Only a manual stock change (an Update save) answers a confirm request.',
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

/** The one correction a movement can have (D-091): its ID is derived from the movement's. */
export const correctionMovementId = (movementId: string) => `corr_${movementId}`;
