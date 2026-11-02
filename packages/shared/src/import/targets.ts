import { z } from 'zod';

import { autoIdSchema } from '../schemas/inventory';
import { IMPORT_MAX_COLUMNS } from '../errors/import-codes';

/**
 * What a column can be imported into (§5.1, with D-136: Unit cost in, "Order up to" out). Not
 * importable: photo, status, procurement, confirm fields, movements, created/updated fields.
 */
export const IMPORT_FIELD_TARGETS = [
  'name',
  'sku',
  'quantity',
  'unit',
  'decimals',
  'minQuantity',
  'unitCost',
  'description',
  'orderLink',
  'category',
  'supplier',
  'location',
] as const;
export type ImportFieldTarget = (typeof IMPORT_FIELD_TARGETS)[number];

/** A custom field's target: `custom:<fieldId>`. */
export type ImportCustomTarget = `custom:${string}`;
export type ImportTarget = ImportFieldTarget | ImportCustomTarget;

export const customTarget = (fieldId: string): ImportCustomTarget => `custom:${fieldId}`;
export const customFieldIdOf = (target: string): string | undefined =>
  target.startsWith('custom:') ? target.slice('custom:'.length) : undefined;

/** The targets as the Columns step names them. */
export const IMPORT_TARGET_LABELS: Readonly<Record<ImportFieldTarget, string>> = Object.freeze({
  name: 'Name',
  sku: 'SKU',
  quantity: 'Quantity',
  unit: 'Unit',
  decimals: 'Decimals',
  minQuantity: 'Minimum',
  unitCost: 'Unit cost',
  description: 'Description',
  orderLink: 'Order link',
  category: 'Category',
  supplier: 'Supplier',
  location: 'Location',
});

const targetSchema = z.union([
  z.enum(IMPORT_FIELD_TARGETS),
  z.custom<ImportCustomTarget>(
    (value) =>
      typeof value === 'string' &&
      value.startsWith('custom:') &&
      autoIdSchema.safeParse(value.slice('custom:'.length)).success,
  ),
]);

/**
 * Target → source column (0-based). A target is mapped once (it's the key); a column may be left
 * out. Two targets never share a column: one cell can't be two things.
 */
export const importMappingSchema = z
  .record(
    z.string(),
    z
      .number()
      .int()
      .min(0)
      .max(IMPORT_MAX_COLUMNS - 1),
  )
  .refine((mapping) => Object.keys(mapping).every((key) => targetSchema.safeParse(key).success), {
    error: 'Unknown target.',
  })
  .refine((mapping) => new Set(Object.values(mapping)).size === Object.keys(mapping).length, {
    error: 'A column can be used once.',
  });
export type ImportMapping = Partial<Record<ImportTarget, number>>;

/**
 * The manager's choices on the Options step (§6, §17). `quantityMode` is **required, with no
 * default** (§17 Q2): nothing is preselected, and the server refuses a config without it.
 */
export const importOptionsSchema = z.strictObject({
  matchKey: z.enum(['sku', 'name']),
  existing: z.enum(['update', 'skip', 'fail']),
  createNew: z.boolean(),
  quantityMode: z.enum(['set', 'add', 'ignore']),
  decimalSeparator: z.enum(['.', ',']),
  unknownRefs: z.enum(['create', 'blank', 'error']),
});
export type ImportOptions = z.output<typeof importOptionsSchema>;
export type QuantityMode = ImportOptions['quantityMode'];

/**
 * What the Options step starts with (§17 Q3, Q5): match by SKU, update existing items, add new
 * ones, create unknown names. **No quantity mode** and no decimal separator: the manager picks the
 * mode every time, and the separator comes from the file or the manager (`decimalStyleOf`).
 */
export const IMPORT_OPTION_DEFAULTS = Object.freeze({
  matchKey: 'sku',
  existing: 'update',
  createNew: true,
  unknownRefs: 'create',
} as const satisfies Partial<ImportOptions>);

/** New items need Name and Unit mapped (§5.2); without them the file can only update. */
export const mappingCanCreate = (mapping: ImportMapping) =>
  mapping.name !== undefined && mapping.unit !== undefined;
