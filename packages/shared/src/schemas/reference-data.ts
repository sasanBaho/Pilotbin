import { z } from 'zod';

import { requestIdSchema } from './common';
import { companyIdSchema } from './ids';
import {
  autoIdSchema,
  contactNameSchema,
  contactPhoneSchema,
  referenceNameSchema,
  referenceNotesSchema,
  supplierEmailSchema,
} from './inventory';

/**
 * Callable inputs and results for categories, suppliers and locations (Phase 3 slice 2, FR-REF,
 * D-072, D-073). Managers create, edit, archive and restore; there is no delete.
 */

export const REFERENCE_KINDS = ['category', 'supplier', 'location'] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];
export const referenceKindSchema = z.enum(REFERENCE_KINDS);

/** The company subcollection each kind lives in. */
export const REFERENCE_COLLECTIONS = {
  category: 'categories',
  supplier: 'suppliers',
  location: 'locations',
} as const satisfies Record<ReferenceKind, string>;

/**
 * At most this many entries of one kind per company, archived ones included (they keep their
 * names, D-072). Keeps the management lists and their listeners bounded (D-073).
 */
export const MAX_REFERENCE_ENTRIES = 500;

/** The fields each kind has besides its status and bookkeeping. */
export const REFERENCE_FIELDS = {
  category: ['name'],
  supplier: ['name', 'contactName', 'email', 'phone', 'notes'],
  location: ['name', 'notes'],
} as const satisfies Record<ReferenceKind, readonly string[]>;
export type ReferenceField = (typeof REFERENCE_FIELDS)[ReferenceKind][number];

// Create -----------------------------------------------------------------------------------------

export const newReferenceEntrySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('category'), name: referenceNameSchema }),
  z.strictObject({
    kind: z.literal('supplier'),
    name: referenceNameSchema,
    contactName: contactNameSchema.optional(),
    email: supplierEmailSchema.optional(),
    phone: contactPhoneSchema.optional(),
    notes: referenceNotesSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('location'),
    name: referenceNameSchema,
    notes: referenceNotesSchema.optional(),
  }),
]);
export type NewReferenceEntry = z.output<typeof newReferenceEntrySchema>;

/**
 * createReferenceEntry. `requestId` makes it idempotent: a retry with the same one returns the
 * entry the first call created (`created: false`) instead of NAME_TAKEN.
 */
export const createReferenceEntryInputSchema = z.strictObject({
  companyId: companyIdSchema,
  requestId: requestIdSchema,
  entry: newReferenceEntrySchema,
});
export type CreateReferenceEntryInput = z.input<typeof createReferenceEntryInputSchema>;

export const createReferenceEntryResultSchema = z.strictObject({
  id: autoIdSchema,
  created: z.boolean(),
});
export type CreateReferenceEntryResult = z.infer<typeof createReferenceEntryResultSchema>;

// Update -----------------------------------------------------------------------------------------

/** Optional fields are cleared with null. Each kind accepts only its own fields. */
export const referenceChangesSchema = z
  .strictObject({
    name: referenceNameSchema.optional(),
    contactName: contactNameSchema.nullable().optional(),
    email: supplierEmailSchema.nullable().optional(),
    phone: contactPhoneSchema.nullable().optional(),
    notes: referenceNotesSchema.nullable().optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, { error: 'Nothing to change.' });
export type ReferenceChanges = z.output<typeof referenceChangesSchema>;

/**
 * updateReferenceEntry (same versioning as updateCompany, D-058): `expectedVersion` must match
 * the stored version unless every requested value is already stored.
 */
export const updateReferenceEntryInputSchema = z
  .strictObject({
    companyId: companyIdSchema,
    kind: referenceKindSchema,
    id: autoIdSchema,
    expectedVersion: z.number().int().min(1),
    changes: referenceChangesSchema,
  })
  .refine(
    (input) =>
      Object.keys(input.changes).every((field) =>
        (REFERENCE_FIELDS[input.kind] as readonly string[]).includes(field),
      ),
    { error: 'That field does not belong to this kind of entry.' },
  );
export type UpdateReferenceEntryInput = z.input<typeof updateReferenceEntryInputSchema>;

export const updateReferenceEntryResultSchema = z.strictObject({
  version: z.number().int().min(1),
  changed: z.boolean(),
});
export type UpdateReferenceEntryResult = z.infer<typeof updateReferenceEntryResultSchema>;

// Archive and restore ---------------------------------------------------------------------------

/** archiveReferenceEntry and restoreReferenceEntry. Repeating either is a no-op. */
export const referenceEntryTargetSchema = z.strictObject({
  companyId: companyIdSchema,
  kind: referenceKindSchema,
  id: autoIdSchema,
});
export type ReferenceEntryTarget = z.input<typeof referenceEntryTargetSchema>;

export const referenceStatusResultSchema = z.strictObject({ changed: z.boolean() });
export type ReferenceStatusResult = z.infer<typeof referenceStatusResultSchema>;
