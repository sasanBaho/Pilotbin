import { selectableOptions, type FieldWithId, type ItemDoc, type Unit } from '@pilotbin/shared';

import { copyName } from './copy-name';
import { draftFromItem, emptyDraft, type ItemDraft } from './item-form';
import type { ReferenceNames } from './queries/reference-names';

/**
 * Duplicate an item (D-098): the Add item form, pre-filled from an active item. Nothing is saved
 * until Save, and the normal create rules apply on the server.
 */

export type LeftOut =
  | { kind: 'category' | 'supplier' | 'location'; name: string }
  | { kind: 'unit'; name: string }
  | { kind: 'option'; field: string; name: string }
  /** A copy by someone without configure_stock_levels (none since D-131; D-077). */
  | { kind: 'levels' };

const KINDS = [
  ['category', 'categoryId'],
  ['supplier', 'supplierId'],
  ['location', 'locationId'],
] as const;

/**
 * The draft for a copy of `item`: the same category, supplier, location, unit and decimals,
 * minimum, reorder level, custom values and order link; the copy name; no SKU, no photo, starting
 * quantity 0. What can no longer be picked for a new item is left out and listed: an archived
 * category, supplier or location; a unit no longer in the company's list; an archived option of
 * a choice field; and, in an employee's copy, the minimum and reorder level. Values of archived
 * custom fields aren't copied (the form shows active fields only).
 */
export function duplicateDraft(
  item: ItemDoc,
  {
    fields,
    units,
    names,
    taken,
    canSetLevels,
  }: {
    fields: readonly FieldWithId[];
    units: readonly Unit[];
    /** null when the names couldn't be read: references are then kept, and the server decides. */
    names: ReferenceNames | null;
    taken: ReadonlySet<string>;
    canSetLevels: boolean;
  },
): { draft: ItemDraft; leftOut: LeftOut[] } {
  const source = draftFromItem(item, fields);
  const leftOut: LeftOut[] = [];
  const draft: ItemDraft = {
    ...source,
    name: copyName(item.name, taken),
    sku: '',
    quantity: '0',
  };
  for (const [kind, field] of KINDS) {
    const id = item[field];
    if (id === null || names === null) continue;
    const entry = names[kind][id];
    if (entry?.status !== 'active') {
      draft[field] = '';
      leftOut.push({ kind, name: entry?.name ?? '' });
    }
  }
  if (!units.some((unit) => unit.label === item.unit)) {
    const fallback = emptyDraft(units[0]);
    draft.unit = fallback.unit;
    draft.precision = fallback.precision;
    leftOut.push({ kind: 'unit', name: item.unit });
  }
  if (!canSetLevels && (source.minQuantity !== '' || source.reorderTarget !== '')) {
    draft.minQuantity = '';
    draft.reorderTarget = '';
    leftOut.push({ kind: 'levels' });
  }
  const custom: Record<string, string> = {};
  for (const entry of fields) {
    const value = source.custom[entry.id];
    if (value === undefined) continue;
    if (
      entry.field.type === 'select' &&
      !selectableOptions(entry.field).some((o) => o.id === value)
    ) {
      const option = entry.field.options?.find((o) => o.id === value);
      leftOut.push({ kind: 'option', field: entry.field.label, name: option?.label ?? '' });
      continue;
    }
    custom[entry.id] = value;
  }
  draft.custom = custom;
  return { draft, leftOut };
}

/** What a copy left out, in words for the notice at the top of the form. */
export function leftOutText(entry: LeftOut): string {
  switch (entry.kind) {
    case 'category':
    case 'supplier':
    case 'location':
      return entry.name === ''
        ? `its ${entry.kind}, which no longer exists`
        : `the ${entry.kind} “${entry.name}”, which is archived`;
    case 'unit':
      return `the unit “${entry.name}”, which is no longer in your list`;
    case 'option':
      return entry.name === ''
        ? `its ${entry.field}, whose choice no longer exists`
        : `“${entry.name}” in ${entry.field}, which is archived`;
    case 'levels':
      return 'the minimum and reorder level, which only managers set';
  }
}
