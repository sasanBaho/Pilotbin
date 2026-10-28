import { z } from 'zod';

import { requestIdSchema } from './common';
import { boundedTextSchema } from './company-profile';
import { companyIdSchema } from './ids';
import {
  autoIdSchema,
  CUSTOM_FIELD_TYPES,
  entryStatusSchema,
  FIELD_APPLIES_TO,
  MAX_SELECT_OPTIONS,
  nameKey,
  OPTION_ID_PATTERN,
  REFERENCE_NAME_MAX,
} from './inventory';

/**
 * Custom-field callables (Phase 3 slice 3, FR-INV-07, D-072, D-074). A field's type is fixed at
 * creation; fields and options are archived, never deleted.
 */

/**
 * At most this many fields per company, archived ones included: archived fields keep their
 * values on items (D-072), and an item holds at most MAX_CUSTOM_VALUES of them (D-074).
 */
export const MAX_CUSTOM_FIELDS = 100;

export const customFieldLabelSchema = boundedTextSchema(1, 40);

/** The refusal of a required field that isn't on all items (D-115), in words. */
export const REQUIRED_NEEDS_ALL = 'A required field must be on all items.';

/** One option as the editor sends it. The browser makes the ID of a new option (D-074). */
export const optionInputSchema = z.strictObject({
  id: z.string().regex(OPTION_ID_PATTERN),
  label: boundedTextSchema(1, REFERENCE_NAME_MAX),
  status: entryStatusSchema,
});
export type OptionInput = z.output<typeof optionInputSchema>;

/** The whole option list, in display order: IDs unique, labels unique ignoring case. */
export const optionListSchema = z
  .array(optionInputSchema)
  .min(1, { error: 'Add at least one option.' })
  .max(MAX_SELECT_OPTIONS, { error: `Use at most ${String(MAX_SELECT_OPTIONS)} options.` })
  .refine((options) => new Set(options.map((o) => o.id)).size === options.length, {
    error: 'Option IDs must be unique.',
  })
  .refine((options) => new Set(options.map((o) => nameKey(o.label))).size === options.length, {
    error: 'Two options have the same name.',
  });

export const newCustomFieldSchema = z
  .strictObject({
    label: customFieldLabelSchema,
    type: z.enum(CUSTOM_FIELD_TYPES),
    required: z.boolean(),
    options: optionListSchema.optional(),
    /** D-115: where it shows; absent means all. */
    appliesTo: z.enum(FIELD_APPLIES_TO).optional(),
  })
  .refine((field) => (field.type === 'select') === (field.options !== undefined), {
    error: 'Only select fields have options, and they must.',
  })
  .refine((field) => !(field.required && field.appliesTo === 'some'), {
    error: REQUIRED_NEEDS_ALL,
  })
  .refine((field) => field.options?.every((o) => o.status === 'active') ?? true, {
    error: 'New options start active.',
  });
export type NewCustomField = z.output<typeof newCustomFieldSchema>;

/** createCustomField; idempotent per requestId like createReferenceEntry (D-073). */
export const createCustomFieldInputSchema = z.strictObject({
  companyId: companyIdSchema,
  requestId: requestIdSchema,
  field: newCustomFieldSchema,
});
export type CreateCustomFieldInput = z.input<typeof createCustomFieldInputSchema>;

export const createCustomFieldResultSchema = z.strictObject({
  id: autoIdSchema,
  created: z.boolean(),
});
export type CreateCustomFieldResult = z.infer<typeof createCustomFieldResultSchema>;

/**
 * updateCustomField. There is no `type`: it is fixed after creation (D-072). `options` is the
 * whole list; every stored option must still be in it (archive one instead of removing it).
 */
export const customFieldChangesSchema = z
  .strictObject({
    label: customFieldLabelSchema.optional(),
    required: z.boolean().optional(),
    options: optionListSchema.optional(),
    /** D-115. With `required`, checked against the stored field by the callable. */
    appliesTo: z.enum(FIELD_APPLIES_TO).optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, { error: 'Nothing to change.' })
  .refine((changes) => !(changes.required === true && changes.appliesTo === 'some'), {
    error: REQUIRED_NEEDS_ALL,
  });
export type CustomFieldChanges = z.output<typeof customFieldChangesSchema>;

export const updateCustomFieldInputSchema = z.strictObject({
  companyId: companyIdSchema,
  id: autoIdSchema,
  expectedVersion: z.number().int().min(1),
  changes: customFieldChangesSchema,
});
export type UpdateCustomFieldInput = z.input<typeof updateCustomFieldInputSchema>;

export const updateCustomFieldResultSchema = z.strictObject({
  version: z.number().int().min(1),
  changed: z.boolean(),
});
export type UpdateCustomFieldResult = z.infer<typeof updateCustomFieldResultSchema>;

/** archiveCustomField and restoreCustomField. Repeating either is a no-op. */
export const customFieldTargetSchema = z.strictObject({
  companyId: companyIdSchema,
  id: autoIdSchema,
});
export type CustomFieldTarget = z.input<typeof customFieldTargetSchema>;

export const customFieldStatusResultSchema = z.strictObject({ changed: z.boolean() });
export type CustomFieldStatusResult = z.infer<typeof customFieldStatusResultSchema>;
