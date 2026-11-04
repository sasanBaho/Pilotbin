import {
  cellText,
  customFieldIdOf,
  formatMoney,
  formatQuantity,
  IMPORT_TARGET_LABELS,
  type Currency,
  type FieldWithId,
  type ImportFieldTarget,
  type ImportMapping,
  type ImportPreviewRow,
} from '@pilotbin/shared';

/** A diff value is cut here on the row; the whole value is in the problem report or the file. */
const SHOWN_MAX = 60;

/** What a column is imported into, as the Columns step names it; custom fields by label. */
export function targetLabel(target: string, fields: readonly FieldWithId[]): string {
  const fieldId = customFieldIdOf(target);
  if (fieldId !== undefined) {
    return fields.find((f) => f.id === fieldId)?.field.label ?? 'A custom field';
  }
  return target in IMPORT_TARGET_LABELS
    ? IMPORT_TARGET_LABELS[target as ImportFieldTarget]
    : target;
}

type Change = ImportPreviewRow['changes'][number];

export interface LineContext {
  fields: readonly FieldWithId[];
  currency: Currency;
}

const qty = (value: number) => formatQuantity(value, 3);

function shown(field: string, value: string | number | boolean | null, currency: Currency) {
  if (value === null || value === '') return '(empty)';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') {
    return field === 'unitCost' ? formatMoney(value, currency) : qty(value);
  }
  return value.length > SHOWN_MAX ? `${value.slice(0, SHOWN_MAX - 1)}…` : value;
}

/**
 * One line of a row's diff on the Preview step (D-159 §5.5): "Quantity 12 → 20", "Quantity 12 + 8
 * = 20", "Supplier (empty) → Acme"; a new item's values as "Name: Primer". Text, never markup.
 */
export function changeLine(change: Change, ctx: LineContext, isNew: boolean): string {
  if (change.field === 'quantity' && 'mode' in change) {
    if (isNew) return `Quantity: ${qty(change.to)}`;
    return change.mode === 'add'
      ? `Quantity ${qty(change.from)} + ${qty(change.add)} = ${qty(change.to)}`
      : `Quantity ${qty(change.from)} → ${qty(change.to)}`;
  }
  const { field, from, to } = change;
  const label = targetLabel(field, ctx.fields);
  if (isNew) return `${label}: ${shown(field, to, ctx.currency)}`;
  return `${label} ${shown(field, from, ctx.currency)} → ${shown(field, to, ctx.currency)}`;
}

/** "Row 4 · Primer 1 L": the row number, then the Name cell, or the SKU without one. */
export function rowLabel(row: ImportPreviewRow, mapping: ImportMapping): string {
  const cell = (column: number | undefined) => {
    if (column === undefined) return '';
    const found = row.cells.find((c) => c.column === column);
    return found === undefined ? '' : cellText(found.value);
  };
  const name = cell(mapping.name) || cell(mapping.sku);
  return name === '' ? `Row ${String(row.rowNo)}` : `Row ${String(row.rowNo)} · ${name}`;
}
