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
  | { kind: 'levels' }
  /** A manager's copy whose source cost couldn't be read (D-136). */
  | { kind: 'cost' };

const KINDS = [
  ['category', 'categoryId'],
  ['supplier', 'supplierId'],
  ['location', 'locationId'],
] as const;

/**
 * The draft for a copy of `item`: the same category, supplier, location and unit, minimum, custom
 * values and order link; the copy name; no SKU, no photo, starting quantity 0. The decimals are the
 * unit's (D-146), not the source's: an item whose decimals were set by hand before D-146 has a copy
 * at its unit's precision. What can no longer be picked for a new item is left out and listed: an archived
 * category, supplier or location; a unit no longer in the company's list; an archived option of
 * a choice field; and, in an employee's copy without "Set the minimum", the minimum. Values of archived
 * custom fields aren't copied (the form shows active fields only).
 *
 * The unit cost (D-136, owner): a manager's copy carries it (`cost`: the source's, read only for
 * managers); an employee's copy never has one, and nothing says so, since they never see costs.
 */
export function duplicateDraft(
  item: ItemDoc,
  {
    fields,
    units,
    names,
    taken,
    canSetLevels,
    cost = { minor: null },
  }: {
    fields: readonly FieldWithId[];
    units: readonly Unit[];
    /** null when the names couldn't be read: references are then kept, and the server decides. */
    names: ReferenceNames | null;
    taken: ReadonlySet<string>;
    canSetLevels: boolean;
    /** The source's cost, for a manager's copy; `unreadable` when its read failed. */
    cost?: { minor: number | null } | 'unreadable';
  },
): { draft: ItemDraft; leftOut: LeftOut[] } {
  const source = draftFromItem(item, fields, cost === 'unreadable' ? null : cost.minor);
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
  const unit = units.find((entry) => entry.label === item.unit);
  if (unit === undefined) {
    const fallback = emptyDraft(units[0]);
    draft.unit = fallback.unit;
    draft.precision = fallback.precision;
    leftOut.push({ kind: 'unit', name: item.unit });
  } else {
    draft.precision = String(unit.precision);
  }
  if (cost === 'unreadable') leftOut.push({ kind: 'cost' });
  if (!canSetLevels && source.minQuantity !== '') {
    draft.minQuantity = '';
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
      return 'the minimum, which only managers set here';
    case 'cost':
      return "the unit cost, which couldn't be read";
  }
}
