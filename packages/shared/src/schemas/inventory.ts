import { z } from 'zod';

import { PHOTO_MAX_BYTES, PHOTO_MAX_SIDE } from '../constants/photos';
import { fitsPrecision, MAX_QUANTITY, type Precision } from '../quantity/precision';
import { arrivalDateSchema, arrivalTimeSchema } from './arrival';
import { precisionSchema, timestampSchema, uidSchema, unitLabelSchema } from './common';
import { boundedTextSchema } from './company-profile';
import { orderLinkStoredSchema } from './order-link';

/**
 * Reference data and items (Phase 3, DATABASE_SCHEMA §3.8–3.10, D-072). Every document is strict
 * (unknown keys rejected) and written only by callables; members read them (rules v3).
 */

// Shared pieces --------------------------------------------------------------------------------

/** Firestore auto IDs (20 letters and digits), as used for every document created here. */
export const AUTO_ID_PATTERN = /^[A-Za-z0-9]{20}$/;
export const autoIdSchema = z.string().regex(AUTO_ID_PATTERN);

export const ENTRY_STATUSES = ['active', 'archived'] as const;
export const entryStatusSchema = z.enum(ENTRY_STATUSES);
export type EntryStatus = z.infer<typeof entryStatusSchema>;

const NO_CONTROL_EXCEPT_NEWLINE = /^[^\p{Cc}\p{Cf}]*$/u;

/**
 * Multi-line text (notes, descriptions): NFKC, trimmed, line endings unified, at most `max`
 * characters; control and format characters other than the newline are refused.
 */
export function multilineTextSchema(max: number) {
  return z
    .string()
    .transform((value) => value.normalize('NFKC').replace(/\r\n?/g, '\n').trim())
    .pipe(
      z
        .string()
        .min(1, { error: 'Required.' })
        .max(max, { error: `Use at most ${String(max)} characters.` })
        .refine((value) => NO_CONTROL_EXCEPT_NEWLINE.test(value.replaceAll('\n', '')), {
          error: 'Contains characters that are not allowed.',
        }),
    );
}

/**
 * The key two names are compared by (D-072): NFKC, whitespace collapsed, trimmed, lower case.
 * "  Paint  Cans" and "paint cans" are the same name. Stored as `nameLower` / `skuLower`.
 */
export function nameKey(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * The longest search key stored for a name (D-214), in characters. A longer search looks up its
 * first NAME_WORD_KEY_MAX characters and checks the rest against the name.
 */
export const NAME_WORD_KEY_MAX = 20;

const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * Where a name key's words begin (D-214): the start, and every letter or digit that follows
 * anything else. "blue-ink (10 pk)" → "blue-ink (10 pk)", "ink (10 pk)", "10 pk)", "pk)".
 */
export function wordStarts(key: string): number[] {
  const chars = Array.from(key);
  const starts: number[] = [];
  chars.forEach((char, i) => {
    if (i === 0 || (WORD_CHAR.test(char) && !WORD_CHAR.test(chars[i - 1] ?? ''))) starts.push(i);
  });
  return starts;
}

/**
 * An item's `nameWords` (D-214): every prefix, up to NAME_WORD_KEY_MAX characters, of the name
 * key read from each word start, so a search for the start of any word finds the item with one
 * `array-contains` query. "Blue ink" → b, bl, blu, blue, blue i, blue in, blue ink, i, in, ink.
 * Counted in characters, never splitting one; none ends with a space (a search never does).
 */
export function nameWords(name: string): string[] {
  const chars = Array.from(nameKey(name));
  const words = new Set<string>();
  for (const start of wordStarts(chars.join(''))) {
    const end = Math.min(chars.length, start + NAME_WORD_KEY_MAX);
    for (let i = start + 1; i <= end; i += 1) {
      if (chars[i - 1] !== ' ') words.add(chars.slice(start, i).join(''));
    }
  }
  return [...words];
}

/** Whether a name key has the search key at one of its word starts (D-214). */
export function matchesWordStart(key: string, search: string): boolean {
  const chars = Array.from(key);
  return wordStarts(key).some((start) => chars.slice(start).join('').startsWith(search));
}

/** Category, supplier and location names: 1–80 characters of single-line text. */
export const REFERENCE_NAME_MAX = 80;
export const referenceNameSchema = boundedTextSchema(1, REFERENCE_NAME_MAX);

/** A stored name and its key must agree; the server never stores one without the other. */
const keyMatches = (doc: { name: string; nameLower: string }) =>
  doc.nameLower === nameKey(doc.name);

const audited = {
  createdAt: timestampSchema,
  createdBy: uidSchema,
  updatedAt: timestampSchema,
  version: z.number().int().min(1),
};

// Categories, suppliers, locations -------------------------------------------------------------

/** companies/{cid}/categories/{id} — §3.8. */
export const categoryDocSchema = z
  .strictObject({
    name: referenceNameSchema,
    nameLower: z.string(),
    status: entryStatusSchema,
    ...audited,
  })
  .refine(keyMatches, { error: 'nameLower must be the key of name.' });
export type CategoryDoc = z.infer<typeof categoryDocSchema>;

/** A supplier contact phone: digits, spaces, + ( ) - . and an optional extension. */
export const contactPhoneSchema = boundedTextSchema(3, 30).pipe(
  z
    .string()
    .regex(/^\+?[0-9 ().-]{3,25}(?: ?(?:ext\.?|x) ?[0-9]{1,6})?$/i, {
      error: 'Enter a phone number using digits, spaces and + ( ) - .',
    })
    .refine((value) => /[0-9].*[0-9].*[0-9]/.test(value), { error: 'Enter a phone number.' }),
);

/** A supplier contact name: single-line, 1–80 characters. */
export const contactNameSchema = boundedTextSchema(1, REFERENCE_NAME_MAX);

/** A supplier contact email, trimmed and lower-cased. */
export const supplierEmailSchema = z
  .string()
  .transform((value) => value.trim().toLowerCase())
  .pipe(z.email().max(254));

/** Supplier and location notes: up to 500 characters, line breaks kept. */
export const referenceNotesSchema = multilineTextSchema(500);

/**
 * companies/{cid}/suppliers/{id} — §3.8, FR-REF-02. Contact details are personal data for a sole
 * trader: they never go into audit metadata, only their field names (D-072).
 */
export const supplierDocSchema = z
  .strictObject({
    name: referenceNameSchema,
    nameLower: z.string(),
    contactName: contactNameSchema.optional(),
    email: supplierEmailSchema.optional(),
    phone: contactPhoneSchema.optional(),
    notes: referenceNotesSchema.optional(),
    status: entryStatusSchema,
    ...audited,
  })
  .refine(keyMatches, { error: 'nameLower must be the key of name.' });
export type SupplierDoc = z.infer<typeof supplierDocSchema>;

/** companies/{cid}/locations/{id} — §3.8, FR-REF-03 (a flat list in the MVP). */
export const locationDocSchema = z
  .strictObject({
    name: referenceNameSchema,
    nameLower: z.string(),
    notes: referenceNotesSchema.optional(),
    status: entryStatusSchema,
    ...audited,
  })
  .refine(keyMatches, { error: 'nameLower must be the key of name.' });
export type LocationDoc = z.infer<typeof locationDocSchema>;

// Custom fields --------------------------------------------------------------------------------

export const CUSTOM_FIELD_TYPES = ['text', 'number', 'date', 'select', 'boolean'] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

/** At most this many active custom fields per company (DATABASE_SCHEMA §3.9). */
export const MAX_ACTIVE_CUSTOM_FIELDS = 25;
export const MAX_SELECT_OPTIONS = 100;
export const CUSTOM_TEXT_MAX = 500;

/** Select options have stable IDs; an item stores the ID, so a renamed option follows (D-072). */
export const OPTION_ID_PATTERN = /^[A-Za-z0-9]{8}$/;
export const selectOptionSchema = z.strictObject({
  id: z.string().regex(OPTION_ID_PATTERN),
  label: boundedTextSchema(1, REFERENCE_NAME_MAX),
  /** Removing an option archives it, so items that use it still show it (D-072). */
  status: entryStatusSchema,
});
export type SelectOption = z.infer<typeof selectOptionSchema>;

/**
 * companies/{cid}/customFields/{id} — §3.9, FR-INV-07, D-072: the type is fixed after creation;
 * archiving keeps item values (restoring brings them back); options are archived, never removed;
 * there is no hard delete. `options` exists exactly for select fields, with unique IDs and
 * labels unique ignoring case.
 */
/**
 * Where a custom field shows (D-115): `all` on every item, `some` only on items that hold a value
 * for it. Absent means `all`, so fields made before D-115 behave as before.
 */
export const FIELD_APPLIES_TO = ['all', 'some'] as const;
export type FieldAppliesTo = (typeof FIELD_APPLIES_TO)[number];

/** Whether a field shows on an item with these values (D-115). */
export function fieldShowsOn(
  field: { appliesTo?: FieldAppliesTo | undefined },
  value: unknown,
): boolean {
  return field.appliesTo !== 'some' || value !== undefined;
}

export const customFieldDocSchema = z
  .strictObject({
    label: boundedTextSchema(1, 40),
    type: z.enum(CUSTOM_FIELD_TYPES),
    options: z.array(selectOptionSchema).min(1).max(MAX_SELECT_OPTIONS).optional(),
    /** Applies to new items only. Only with `appliesTo` all (D-115). */
    required: z.boolean(),
    appliesTo: z.enum(FIELD_APPLIES_TO).optional(),
    order: z.number().int().min(0).max(999),
    status: entryStatusSchema,
    ...audited,
  })
  .refine((field) => (field.type === 'select') === (field.options !== undefined), {
    error: 'Only select fields have options, and they must.',
  })
  .refine((field) => !(field.required && field.appliesTo === 'some'), {
    error: 'A required field must be on all items.',
  })
  .refine(
    (field) =>
      field.options === undefined ||
      (new Set(field.options.map((o) => o.id)).size === field.options.length &&
        new Set(field.options.map((o) => nameKey(o.label))).size === field.options.length),
    { error: 'Option IDs and labels must be unique.' },
  );
export type CustomFieldDoc = z.infer<typeof customFieldDocSchema>;

/**
 * One stored custom value. Its kind follows the field's type (text → string, number → number,
 * date → Timestamp, select → option ID, boolean → boolean); the callables check that against
 * the field definition, since a document can't see its fields.
 */
export const customValueSchema = z.union([
  z.string().max(CUSTOM_TEXT_MAX),
  z.number().refine(Number.isFinite),
  z.boolean(),
  timestampSchema,
]);

// Items ----------------------------------------------------------------------------------------

export const ITEM_NAME_MAX = 120;
export const SKU_MAX = 64;
/** Values of archived fields are kept (D-072), so allow more keys than active fields. */
export const MAX_CUSTOM_VALUES = 100;

const quantitySchema = z
  .number()
  .refine((value) => Number.isFinite(value) && Math.abs(value) <= MAX_QUANTITY, {
    error: 'Enter a quantity.',
  });

/**
 * A Storage download URL with its token (D-094): Firebase's host, or the emulator on this
 * machine. The token is a bearer secret (SECURITY §6.4); replacing the photo rotates it.
 */
export const PHOTO_URL_PATTERN =
  /^(https:\/\/firebasestorage\.googleapis\.com|http:\/\/(127\.0\.0\.1|localhost):[0-9]{2,5})\/v0\/b\/[a-z0-9._-]{3,222}\/o\/[A-Za-z0-9%._-]{1,400}\?alt=media&token=[0-9a-f-]{36}$/;
const photoUrlSchema = z.string().max(800).regex(PHOTO_URL_PATTERN);

/** What a page needs to show a photo; also attachItemPhoto's result. */
export const itemPhotoPublicSchema = z.strictObject({
  url: photoUrlSchema,
  thumbUrl: photoUrlSchema,
  width: z.number().int().min(1).max(PHOTO_MAX_SIDE),
  height: z.number().int().min(1).max(PHOTO_MAX_SIDE),
});

/**
 * items/{id}.photo (D-094): JPEG, the photo at most 1600 px a side and a 320 px thumbnail, each
 * at most 2 MB. The files live at itemPhotoPath(…, intentId, …); the intent ID tells a later
 * attach or remove which files it replaced.
 */
export const itemPhotoSchema = itemPhotoPublicSchema.extend({
  intentId: autoIdSchema,
  sizeBytes: z.number().int().min(1).max(PHOTO_MAX_BYTES),
  thumbSizeBytes: z.number().int().min(1).max(PHOTO_MAX_BYTES),
  uploadedBy: uidSchema,
  uploadedAt: timestampSchema,
});
export type ItemPhoto = z.infer<typeof itemPhotoSchema>;

/**
 * The item's restock state (Phase 6, D-125), mirroring its one open purchase request so every
 * member's lists and the item page show Reported, Ordered and Overdue with no extra read. Written
 * only inside the request transactions (AI guide rule 15c); never by item edits, and those
 * writes never change the item's `updatedAt` or `version` (D-125, as D-109 for confirm requests).
 * The request's ID is also the one-open-request-per-item guard.
 */
export const procurementSchema = z
  .strictObject({
    state: z.enum(['none', 'reported', 'ordered']),
    requestId: autoIdSchema.optional(),
    reportedAt: timestampSchema.optional(),
    orderedAt: timestampSchema.optional(),
    /** The estimate as typed, in the company's time zone, and when it becomes overdue. */
    expectedArrivalDate: arrivalDateSchema.optional(),
    expectedArrivalTime: arrivalTimeSchema.optional(),
    overdueFrom: timestampSchema.optional(),
    /** More than 0 after a partial delivery. */
    receivedSoFar: quantitySchema.optional(),
  })
  .refine((p) => (p.state === 'none') === (p.requestId === undefined), {
    error: 'An open request has an ID; no request has none.',
  })
  .refine((p) => p.state !== 'none' || Object.keys(p).length === 1, {
    error: 'No open request, nothing else.',
  })
  .refine((p) => p.state !== 'reported' || p.reportedAt !== undefined, {
    error: 'A report says when.',
  })
  .refine(
    (p) =>
      p.state === 'ordered'
        ? p.orderedAt !== undefined &&
          p.expectedArrivalDate !== undefined &&
          p.overdueFrom !== undefined
        : p.orderedAt === undefined &&
          p.expectedArrivalDate === undefined &&
          p.expectedArrivalTime === undefined &&
          p.overdueFrom === undefined &&
          p.receivedSoFar === undefined,
    {
      error:
        'Only an order has its date, overdue time and deliveries; it always has the first two.',
    },
  )
  .refine((p) => p.expectedArrivalTime === undefined || p.expectedArrivalDate !== undefined, {
    error: 'A time goes with a date.',
  });
export type Procurement = z.infer<typeof procurementSchema>;

const optionalRefSchema = autoIdSchema.nullable();

/** companies/{cid}/items/{id} — §3.10, FR-INV-01. Item names are not unique; SKUs are. */
export const itemDocSchema = z
  .strictObject({
    name: boundedTextSchema(1, ITEM_NAME_MAX),
    nameLower: z.string(),
    /**
     * The name's word-start keys, for search (D-214): `nameWords(name)`, written with every name.
     * Absent on an item stored before D-214 until the backfill writes it (it isn't found by name
     * until then). Not checked against the name when read, so an item never drops out of a list.
     */
    nameWords: z
      .array(z.string().min(1).max(NAME_WORD_KEY_MAX))
      .max(ITEM_NAME_MAX * NAME_WORD_KEY_MAX)
      .optional(),
    sku: boundedTextSchema(1, SKU_MAX).optional(),
    skuLower: z.string().optional(),
    description: multilineTextSchema(2000).optional(),
    /** Where to order it (D-097): an https address in its normalised form; never fetched. */
    orderLink: orderLinkStoredSchema.optional(),
    categoryId: optionalRefSchema,
    supplierId: optionalRefSchema,
    locationId: optionalRefSchema,
    photo: itemPhotoSchema.optional(),
    custom: z
      .record(autoIdSchema, customValueSchema)
      .refine((values) => Object.keys(values).length <= MAX_CUSTOM_VALUES, {
        error: 'Too many custom values.',
      }),
    unit: unitLabelSchema,
    precision: precisionSchema,
    quantity: quantitySchema,
    /** null: no low-stock tracking. */
    minQuantity: quantitySchema.min(0).nullable(),
    reorderTarget: quantitySchema.min(0).optional(),
    /** Derived: minQuantity !== null && quantity <= minQuantity (written with every change). */
    lowStock: z.boolean(),
    status: entryStatusSchema,
    procurement: procurementSchema,
    lastMovementAt: timestampSchema.optional(),
    /**
     * When this item's usage began to be stored (D-101): its creation for a newer item, else its
     * first movement after usage was introduced. Absent until then.
     */
    usageFrom: timestampSchema.optional(),
    /**
     * An open "please confirm quantity" request includes this item (D-093, D-109): exactly
     * `true` with the request's ID, or both absent. Set and cleared only by sending, answering,
     * cancelling and archiving; never by item edits, and they never change `updatedAt` or
     * `version`. The Items banner counts `pendingConfirm == true`; `confirmRequestId` isn't
     * queried (its single-field index is exempted).
     */
    pendingConfirm: z.literal(true).optional(),
    confirmRequestId: autoIdSchema.optional(),
    createdAt: timestampSchema,
    createdBy: uidSchema,
    createdByName: z.string().max(80),
    updatedAt: timestampSchema,
    updatedBy: uidSchema,
    version: z.number().int().min(1),
  })
  .refine((item) => item.nameLower === nameKey(item.name), {
    error: 'nameLower must be the key of name.',
  })
  .refine(
    (item) =>
      item.sku === undefined ? item.skuLower === undefined : item.skuLower === nameKey(item.sku),
    { error: 'skuLower must be the key of sku.' },
  )
  .refine(
    (item) => {
      const p = item.precision as Precision;
      return (
        fitsPrecision(item.quantity, p) &&
        (item.minQuantity === null || fitsPrecision(item.minQuantity, p)) &&
        (item.reorderTarget === undefined || fitsPrecision(item.reorderTarget, p))
      );
    },
    { error: 'Quantities must fit the item precision.' },
  )
  .refine(
    (item) => item.lowStock === (item.minQuantity !== null && item.quantity <= item.minQuantity),
    { error: 'lowStock must match quantity and minQuantity.' },
  )
  .refine((item) => (item.pendingConfirm === true) === (item.confirmRequestId !== undefined), {
    error: 'pendingConfirm and confirmRequestId go together (D-093).',
  });
export type ItemDoc = z.infer<typeof itemDocSchema>;

// Uniqueness guards ----------------------------------------------------------------------------

/** What a guard reserves: a reference-data name, or an item SKU (D-072). */
export const GUARD_KINDS = ['category', 'supplier', 'location', 'sku'] as const;
export type GuardKind = (typeof GUARD_KINDS)[number];

/** The guard document ID: `{kind}_{64 hex}` (SHA-256 of the key, computed on the server). */
export const GUARD_ID_PATTERN = /^(category|supplier|location|sku)_[0-9a-f]{64}$/;

/**
 * companies/{cid}/uniq/{guardId} — server-only (no client access). Holds the name for the entry
 * `refId` while that entry exists, archived or not (D-072).
 */
export const uniqGuardDocSchema = z.strictObject({
  kind: z.enum(GUARD_KINDS),
  refId: autoIdSchema,
  createdAt: timestampSchema,
});
export type UniqGuardDoc = z.infer<typeof uniqGuardDocSchema>;
