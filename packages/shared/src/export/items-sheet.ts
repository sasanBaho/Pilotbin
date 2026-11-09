import type { FieldWithId } from '../inventory/custom-values';
import { currencySymbol, type Currency } from '../money/money';
import {
  num,
  text,
  utcDateCell,
  yesNo,
  zonedDateTimeCell,
  type ExportCell,
  type ExportColumn,
  type ExportSheet,
} from './cells';

/** A custom value as read on the server: a date field's Timestamp is passed as its epoch ms. */
export type ExportCustomValue = string | number | boolean | { dateMs: number };

/** What the Items sheet needs of one item (DATABASE_SCHEMA §3.10, §3.10a). */
export interface ExportItem {
  id: string;
  name: string;
  sku?: string | undefined;
  quantity: number;
  unit: string;
  precision: number;
  minQuantity: number | null;
  /** From itemCosts/{id}; absent when the item has no cost. */
  unitCostMinor?: number | undefined;
  description?: string | undefined;
  orderLink?: string | undefined;
  categoryId: string | null;
  supplierId: string | null;
  locationId: string | null;
  custom: Readonly<Record<string, ExportCustomValue>>;
  lowStock: boolean;
  status: 'active' | 'archived';
  lastMovementAtMs?: number | undefined;
}

/** Category, supplier and location names by ID, archived ones included. */
export interface ExportReferenceNames {
  categories: ReadonlyMap<string, string>;
  suppliers: ReadonlyMap<string, string>;
  locations: ReadonlyMap<string, string>;
}

export interface ItemsSheetInput {
  items: readonly ExportItem[];
  fields: readonly FieldWithId[];
  references: ExportReferenceNames;
  timeZone: string;
  includeArchived: boolean;
}

export const ITEMS_SHEET_NAME = 'Items';

/**
 * The importable columns, headed with the names Import's suggestions match (D-173), so the sheet
 * goes back in with no edits: "Min quantity" is Import's Minimum, "Unit cost" its Unit cost.
 */
const LEADING_COLUMNS: readonly ExportColumn[] = [
  { header: 'Name', width: 32 },
  { header: 'SKU', width: 14 },
  { header: 'Quantity', width: 11 },
  { header: 'Unit', width: 10 },
  { header: 'Decimals', width: 9 },
  { header: 'Min quantity', width: 13 },
  { header: 'Unit cost', width: 12 },
  { header: 'Description', width: 40 },
  { header: 'Order link', width: 30 },
  { header: 'Category', width: 18 },
  { header: 'Supplier', width: 18 },
  { header: 'Location', width: 18 },
];

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

/** Active custom fields, in the item form's order: Import maps only active ones (§5.1). */
export function exportedFields(fields: readonly FieldWithId[]): FieldWithId[] {
  return fields
    .filter(({ field }) => field.status === 'active')
    .sort(
      (a, b) => a.field.order - b.field.order || collator.compare(a.field.label, b.field.label),
    );
}

/** A custom value as Import reads it back: option labels, Yes/No, real dates and numbers. */
function customCell({ field }: FieldWithId, value: ExportCustomValue | undefined): ExportCell {
  if (value === undefined) return null;
  switch (field.type) {
    case 'text':
      return typeof value === 'string' ? text(value) : null;
    case 'number':
      return typeof value === 'number' ? num(value) : null;
    case 'boolean':
      return typeof value === 'boolean' ? yesNo(value) : null;
    case 'date':
      return typeof value === 'object' ? utcDateCell(value.dateMs) : null;
    case 'select': {
      // Archived options still name the value the item holds (D-072).
      const option = field.options?.find((o) => o.id === value);
      return option === undefined ? null : text(option.label);
    }
  }
}

/**
 * The Items sheet (D-173): one row per item, sorted by name; archived items only when asked, with
 * a Status column then. Low stock and Last stock change are for reading; Import ignores them.
 */
export function itemsSheet(input: ItemsSheetInput): ExportSheet {
  const fields = exportedFields(input.fields);
  const columns: ExportColumn[] = [
    ...LEADING_COLUMNS,
    ...fields.map(({ field }) => ({ header: field.label, width: 16 })),
    ...(input.includeArchived ? [{ header: 'Status', width: 10 }] : []),
    { header: 'Low stock', width: 10 },
    { header: 'Last stock change', width: 18 },
  ];
  const items = input.items
    .filter((item) => input.includeArchived || item.status === 'active')
    .sort(
      (a, b) =>
        collator.compare(a.name, b.name) ||
        collator.compare(a.sku ?? '', b.sku ?? '') ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  const nameOf = (names: ReadonlyMap<string, string>, id: string | null) =>
    id === null ? null : text(names.get(id));
  const rows = items.map((item): ExportCell[] => [
    text(item.name),
    text(item.sku),
    num(item.quantity),
    text(item.unit),
    num(item.precision),
    num(item.minQuantity),
    item.unitCostMinor === undefined
      ? null
      : { t: 'number', v: item.unitCostMinor / 100, money: true },
    text(item.description),
    text(item.orderLink),
    nameOf(input.references.categories, item.categoryId),
    nameOf(input.references.suppliers, item.supplierId),
    nameOf(input.references.locations, item.locationId),
    ...fields.map((field) => customCell(field, item.custom[field.id])),
    ...(input.includeArchived ? [text(item.status === 'active' ? 'Active' : 'Archived')] : []),
    yesNo(item.lowStock),
    item.lastMovementAtMs === undefined
      ? null
      : zonedDateTimeCell(item.lastMovementAtMs, input.timeZone),
  ]);
  return { name: ITEMS_SHEET_NAME, columns, rows };
}

/**
 * The Unit cost column's number format: the company's currency symbol, two decimals (D-136:
 * costs carry no currency of their own, so the sheet shows the company's current one).
 */
export function moneyFormatCode(currency: Currency): string {
  return `"${currencySymbol(currency).replaceAll('"', '')}"#,##0.00`;
}
