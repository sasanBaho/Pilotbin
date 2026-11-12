import {
  boundedTextSchema,
  CUSTOM_TEXT_MAX,
  fitsPrecision,
  ITEM_NAME_MAX,
  MAX_QUANTITY,
  moneyInputText,
  multilineTextSchema,
  parseMoney,
  completeOrderLink,
  normalizeOrderLink,
  orderLinkInputSchema,
  selectableOptions,
  SKU_MAX,
  timestampSchema,
  unitLabelSchema,
  type CreateItemInput,
  type CustomValueInput,
  type FieldWithId,
  type ItemDoc,
  type Precision,
  type UnitChoice,
  type UpdateItemInput,
} from '@pilotbin/shared';

/**
 * The item form (D-080): what a person types, checked with the same rules the server uses, then
 * turned into a createItem input or an updateItem change set. Numbers stay text until saved, so
 * a half-typed "3." isn't rewritten under the cursor.
 */
export interface ItemDraft {
  name: string;
  /** Where to order it (D-097); blank for none. */
  orderLink: string;
  sku: string;
  description: string;
  categoryId: string;
  supplierId: string;
  locationId: string;
  /** A unit from the list (its label), or one typed under "Other". */
  unit: { label: string } | { other: { label: string; precision: number } };
  precision: string;
  /** Create only. */
  quantity: string;
  /** configure_stock_levels: every member since D-131 (managers in D-077). */
  minQuantity: string;
  /**
   * The unit cost as typed (D-136), managers only; blank for none. Read with a dot for decimals,
   * like every number on this form. An employee's draft always has it blank, and it is never sent
   * for them.
   */
  unitCost: string;
  /** By field ID: text, a number or a date as typed, an option ID, or 'yes' / 'no'. */
  custom: Record<string, string>;
}

export type ItemField =
  | 'name'
  | 'orderLink'
  | 'sku'
  | 'description'
  | 'unit'
  | 'precision'
  | 'quantity'
  | 'minQuantity'
  | 'unitCost';
export type ItemErrors = Partial<Record<ItemField, string>> & { custom?: Record<string, string> };

const nameSchema = boundedTextSchema(1, ITEM_NAME_MAX);
const skuSchema = boundedTextSchema(1, SKU_MAX);
const descriptionSchema = multilineTextSchema(2000);

export const unitLabelOf = (unit: ItemDraft['unit']) =>
  'label' in unit ? unit.label : unit.other.label;

export function emptyDraft(
  defaultUnit: { label: string; precision: number } | undefined,
): ItemDraft {
  return {
    name: '',
    orderLink: '',
    sku: '',
    description: '',
    categoryId: '',
    supplierId: '',
    locationId: '',
    unit: { label: defaultUnit?.label ?? '' },
    precision: String(defaultUnit?.precision ?? 0),
    quantity: '0',
    minQuantity: '',
    unitCost: '',
    custom: {},
  };
}

/** A stored cost (minor units) as the field starts: "12.50"; blank for none (D-136). */
export const unitCostText = (minor: number | null) => (minor === null ? '' : moneyInputText(minor));

const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * The stored item as a draft, for editing. `unitCostMinor` is the item's cost when a manager
 * edits it (D-136); employees never read it, so theirs is blank.
 */
export function draftFromItem(
  item: ItemDoc,
  fields: readonly FieldWithId[],
  unitCostMinor: number | null = null,
): ItemDraft {
  const custom: Record<string, string> = {};
  for (const { id, field } of fields) {
    const value = item.custom[id];
    if (value === undefined) continue;
    if (field.type === 'boolean') custom[id] = value === true ? 'yes' : 'no';
    else if (field.type === 'date' && timestampSchema.safeParse(value).success) {
      custom[id] = isoDate((value as { toMillis(): number }).toMillis());
    } else if (typeof value === 'string' || typeof value === 'number') custom[id] = String(value);
  }
  return {
    name: item.name,
    orderLink: item.orderLink ?? '',
    sku: item.sku ?? '',
    description: item.description ?? '',
    categoryId: item.categoryId ?? '',
    supplierId: item.supplierId ?? '',
    locationId: item.locationId ?? '',
    unit: { label: item.unit },
    precision: String(item.precision),
    quantity: String(item.quantity),
    minQuantity: item.minQuantity === null ? '' : String(item.minQuantity),
    unitCost: unitCostText(unitCostMinor),
    custom,
  };
}

/** A typed number, or undefined for blank; NaN when it isn't one. */
function parseNumber(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  return /^-?\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}

const firstIssue = (result: {
  success: boolean;
  error?: { issues: Array<{ message: string }> };
}) => (result.success ? undefined : (result.error?.issues[0]?.message ?? 'Check this field.'));

function quantityError(
  text: string,
  precision: number,
  { required, min }: { required: boolean; min: number },
): string | undefined {
  const value = parseNumber(text);
  if (value === undefined) return required ? 'Enter a quantity.' : undefined;
  if (Number.isNaN(value)) return 'Enter a number, like 12 or 3.5.';
  if (value < min) return 'It can’t be below 0.';
  if (Math.abs(value) > MAX_QUANTITY) return 'That number is too large.';
  if (!fitsPrecision(value, precision as Precision)) {
    return precision === 0
      ? 'Use a whole number (this item has no decimals).'
      : `Use at most ${String(precision)} decimal${precision === 1 ? '' : 's'}.`;
  }
  return undefined;
}

/** The unit cost's own words (D-136): at most 2 decimals, never rounded; 0 to 1,000,000.00. */
const MONEY_ERRORS = {
  empty: undefined,
  not_a_number: 'Enter an amount, like 12.50.',
  too_many_decimals: 'Use at most 2 decimals.',
  negative: 'It can’t be below 0.',
  too_large: 'Use at most 1,000,000.00.',
} as const;

function unitCostError(text: string): string | undefined {
  const parsed = parseMoney(text);
  return parsed.ok ? undefined : MONEY_ERRORS[parsed.problem];
}

/** The typed cost in minor units; null when blank (or not valid: checkDraft says why first). */
function unitCostMinor(text: string): number | null {
  const parsed = parseMoney(text);
  return parsed.ok ? parsed.minor : null;
}

/**
 * Whether the form must have a value for this field: a required field on a new item, or on an
 * edited item that already has one (its value can't be removed). An item that never had one (the
 * field was made required later) isn't forced to fill it, so its other changes still save.
 */
export function customRequiredNow(
  field: FieldWithId['field'],
  { creating, previous }: { creating: boolean; previous: string | undefined },
): boolean {
  return field.required && (creating || (previous ?? '').trim() !== '');
}

function customError(
  entry: FieldWithId,
  text: string,
  { creating, previous }: { creating: boolean; previous: string | undefined },
): string | undefined {
  const { field } = entry;
  if (text.trim() === '') {
    if (!customRequiredNow(field, { creating, previous })) return undefined;
    return creating
      ? 'Fill this in: it’s required for new items.'
      : 'This field is required, so it can’t be left empty.';
  }
  switch (field.type) {
    case 'text':
      return text.length > CUSTOM_TEXT_MAX
        ? `Use at most ${String(CUSTOM_TEXT_MAX)} characters.`
        : undefined;
    case 'number':
      return Number.isFinite(parseNumber(text)) ? undefined : 'Enter a number, like 12 or 3.5.';
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text))
        ? undefined
        : 'Enter a date.';
    case 'boolean':
      return text === 'yes' || text === 'no' ? undefined : 'Choose yes or no.';
    case 'select':
      // A value the item already has may be an archived option (D-072); a new one may not.
      return text === previous || selectableOptions(field).some((o) => o.id === text)
        ? undefined
        : 'Choose one of the options.';
  }
}

/**
 * Every error in the draft, by field. `fields` are the active custom fields shown; `previous`
 * is the stored item when editing (its unchanged values are always allowed).
 */
export function checkDraft(
  draft: ItemDraft,
  {
    fields,
    canSetLevels,
    canSetCost = false,
    previous,
  }: {
    fields: readonly FieldWithId[];
    canSetLevels: boolean;
    /** Managers only (D-136): an employee's draft is never checked for a cost. */
    canSetCost?: boolean;
    previous?: ItemDraft;
  },
): ItemErrors {
  const errors: ItemErrors = {};
  const name = firstIssue(nameSchema.safeParse(draft.name));
  if (name !== undefined) errors.name = name === 'Required.' ? 'Give the item a name.' : name;
  if (draft.orderLink.trim() !== '') {
    // D-114: completed first (no scheme gets https://, http:// becomes https://), then checked
    // exactly as the server checks it.
    const orderLink = firstIssue(
      orderLinkInputSchema.safeParse(completeOrderLink(draft.orderLink)),
    );
    if (orderLink !== undefined) errors.orderLink = orderLink;
  }
  if (draft.sku.trim() !== '') {
    const sku = firstIssue(skuSchema.safeParse(draft.sku));
    if (sku !== undefined) errors.sku = sku;
  }
  if (draft.description.trim() !== '') {
    const description = firstIssue(descriptionSchema.safeParse(draft.description));
    if (description !== undefined) errors.description = description;
  }
  const label = unitLabelOf(draft.unit);
  if (label.trim() === '') errors.unit = 'Choose a unit.';
  else if ('other' in draft.unit) {
    const unit = firstIssue(unitLabelSchema.safeParse(label));
    if (unit !== undefined) errors.unit = unit;
  }
  const precision = Number(draft.precision);
  if (!/^[0-3]$/.test(draft.precision)) errors.precision = 'Choose 0 to 3 decimals.';
  const p = Number.isInteger(precision) ? Math.min(3, Math.max(0, precision)) : 0;
  if (previous === undefined) {
    const quantity = quantityError(draft.quantity, p, { required: true, min: 0 });
    if (quantity !== undefined) errors.quantity = quantity;
  }
  if (canSetLevels) {
    const min = quantityError(draft.minQuantity, p, { required: false, min: 0 });
    if (min !== undefined) errors.minQuantity = min;
  }
  if (canSetCost) {
    const cost = unitCostError(draft.unitCost);
    if (cost !== undefined) errors.unitCost = cost;
  }
  const custom: Record<string, string> = {};
  for (const entry of fields) {
    const error = customError(entry, draft.custom[entry.id] ?? '', {
      creating: previous === undefined,
      previous: previous?.custom[entry.id],
    });
    if (error !== undefined) custom[entry.id] = error;
  }
  if (Object.keys(custom).length > 0) errors.custom = custom;
  return errors;
}

export const hasErrors = (errors: ItemErrors) => Object.keys(errors).length > 0;

function customValue(entry: FieldWithId, text: string): CustomValueInput {
  switch (entry.field.type) {
    case 'number':
      return parseNumber(text) ?? 0;
    case 'boolean':
      return text === 'yes';
    case 'date':
      return { date: Date.parse(`${text}T00:00:00Z`) };
    default:
      return text;
  }
}

/** Values for the shown (active) fields; blank means no value. */
function customValues(draft: ItemDraft, fields: readonly FieldWithId[]) {
  const values: Record<string, CustomValueInput> = {};
  for (const entry of fields) {
    const text = draft.custom[entry.id] ?? '';
    if (text.trim() !== '') values[entry.id] = customValue(entry, text);
  }
  return values;
}

const unitChoice = (unit: ItemDraft['unit']): UnitChoice =>
  'label' in unit
    ? { label: unit.label }
    : { other: { label: unit.other.label, precision: unit.other.precision } };

export function toCreateItem(
  draft: ItemDraft,
  {
    fields,
    canSetLevels,
    canSetCost = false,
  }: { fields: readonly FieldWithId[]; canSetLevels: boolean; canSetCost?: boolean },
): CreateItemInput['item'] {
  const min = parseNumber(draft.minQuantity);
  // Managers only (D-136): an employee never sends a cost, whatever the draft holds.
  const cost = canSetCost ? unitCostMinor(draft.unitCost) : null;
  return {
    name: draft.name,
    ...(draft.orderLink.trim() === '' ? {} : { orderLink: completeOrderLink(draft.orderLink) }),
    ...(draft.sku.trim() === '' ? {} : { sku: draft.sku }),
    ...(draft.description.trim() === '' ? {} : { description: draft.description }),
    categoryId: draft.categoryId === '' ? null : draft.categoryId,
    supplierId: draft.supplierId === '' ? null : draft.supplierId,
    locationId: draft.locationId === '' ? null : draft.locationId,
    unit: unitChoice(draft.unit),
    precision: Number(draft.precision),
    quantity: parseNumber(draft.quantity) ?? 0,
    // Employees never send stock levels (D-077).
    minQuantity: canSetLevels && min !== undefined ? min : null,
    ...(cost === null ? {} : { unitCost: cost }),
    custom: customValues(draft, fields),
  };
}

/**
 * What differs from the stored item; null when nothing does. Quantity is never sent. The unit
 * cost only with `canSetCost` (managers, D-136): blank after a cost clears it (`null`).
 */
export function toItemChanges(
  draft: ItemDraft,
  stored: ItemDraft,
  fields: readonly FieldWithId[],
  { canSetCost = false }: { canSetCost?: boolean } = {},
): UpdateItemInput['changes'] | null {
  const changes: Record<string, unknown> = {};
  const text = (field: 'name' | 'orderLink' | 'sku' | 'description') => {
    if (draft[field].trim() === stored[field].trim()) return;
    changes[field] = draft[field].trim() === '' ? null : draft[field];
  };
  if (draft.name.trim() !== stored.name.trim()) changes['name'] = draft.name;
  // The link as it would be sent (D-114), against the stored one: "shop.example.com" is no change
  // to a stored "https://shop.example.com/".
  const link = completeOrderLink(draft.orderLink);
  const linkNow = normalizeOrderLink(link);
  if (link !== stored.orderLink.trim() && !(linkNow.ok && linkNow.href === stored.orderLink)) {
    changes['orderLink'] = link === '' ? null : link;
  }
  text('sku');
  text('description');
  for (const field of ['categoryId', 'supplierId', 'locationId'] as const) {
    if (draft[field] !== stored[field]) changes[field] = draft[field] === '' ? null : draft[field];
  }
  if (unitLabelOf(draft.unit) !== unitLabelOf(stored.unit) || 'other' in draft.unit) {
    changes['unit'] = unitChoice(draft.unit);
  }
  if (draft.precision !== stored.precision) changes['precision'] = Number(draft.precision);
  // Only the minimum: "Reorder up to" left every screen (D-136, D-137); a stored value is never
  // sent, so it stays as it is.
  if (parseNumber(draft.minQuantity) !== parseNumber(stored.minQuantity)) {
    changes['minQuantity'] = parseNumber(draft.minQuantity) ?? null;
  }
  if (canSetCost && unitCostMinor(draft.unitCost) !== unitCostMinor(stored.unitCost)) {
    changes['unitCost'] = unitCostMinor(draft.unitCost);
  }
  const sameCustom = fields.every(
    (entry) => (draft.custom[entry.id] ?? '') === (stored.custom[entry.id] ?? ''),
  );
  if (!sameCustom) changes['custom'] = customValues(draft, fields);
  return Object.keys(changes).length > 0 ? changes : null;
}

/**
 * Fields a person may take off Add item (D-119): Order link, SKU, Description, and custom fields
 * that aren't required. Name and required fields stay. Keys: the draft field, or `custom:<id>`.
 */
export const REMOVABLE_FIXED = [
  ['orderLink', 'Order link'],
  ['sku', 'SKU'],
  ['description', 'Description'],
] as const;
export type FixedRemovable = (typeof REMOVABLE_FIXED)[number][0];
export const customKey = (id: string) => `custom:${id}`;

/**
 * What Add item hides: the fields this person removed, except a required custom field (never
 * removable) and the fields a copy filled in (`kept`: Duplicate shows what it copied).
 */
export function hiddenFields(
  removed: ReadonlySet<string>,
  kept: ReadonlySet<string>,
  fields: readonly FieldWithId[],
): Set<string> {
  const required = new Set(fields.filter((e) => e.field.required).map((e) => customKey(e.id)));
  return new Set([...removed].filter((key) => !kept.has(key) && !required.has(key)));
}

/** The keys a draft has a value for (Duplicate's copied fields stay shown). */
export function filledKeys(draft: ItemDraft): Set<string> {
  const keys: string[] = REMOVABLE_FIXED.flatMap(([key]) =>
    draft[key].trim() === '' ? [] : [key],
  );
  for (const [id, text] of Object.entries(draft.custom)) {
    if (text.trim() !== '') keys.push(customKey(id));
  }
  return new Set(keys);
}

/** The draft with every hidden field blank, so a removed field is never sent. */
export function blankHidden(draft: ItemDraft, hidden: ReadonlySet<string>): ItemDraft {
  const custom = Object.fromEntries(
    Object.entries(draft.custom).map(([id, text]) => [id, hidden.has(customKey(id)) ? '' : text]),
  );
  const fixed = Object.fromEntries(
    REMOVABLE_FIXED.flatMap(([key]) => (hidden.has(key) ? [[key, '']] : [])),
  ) as Partial<Record<FixedRemovable, string>>;
  return { ...draft, ...fixed, custom };
}
