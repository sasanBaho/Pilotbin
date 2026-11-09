import type { MovementSourceType } from '../schemas/movements';
import { num, text, zonedDateTimeCell, type ExportCell, type ExportSheet } from './cells';

/** What the Stock history sheet needs of one movement (DATABASE_SCHEMA §3.11). */
export interface ExportMovement {
  createdAtMs: number;
  itemId: string;
  /** The name and unit when the change was made. */
  itemName: string;
  unit: string;
  delta: number;
  previousQuantity: number;
  newQuantity: number;
  sourceType: MovementSourceType;
  /** It answered a confirm request (D-093). */
  confirmed: boolean;
  /** What the person wrote (D-086); the owner chose to include it (D-173). */
  note?: string | undefined;
  performedByName: string;
}

export const HISTORY_SHEET_NAME = 'Stock history';

const TYPE_LABELS: Readonly<Record<MovementSourceType, string>> = Object.freeze({
  manual: 'Update',
  delivery: 'Delivery',
  import: 'Import',
  initial: 'Starting stock',
  correction: 'Correction',
});

const COLUMNS = [
  { header: 'Date and time', width: 18 },
  { header: 'Item', width: 32 },
  { header: 'SKU', width: 14 },
  { header: 'Change', width: 10 },
  { header: 'Before', width: 10 },
  { header: 'After', width: 10 },
  { header: 'Unit', width: 10 },
  { header: 'Type', width: 14 },
  { header: 'Note', width: 40 },
  { header: 'By', width: 22 },
] as const;

/**
 * The Stock history sheet (D-173): one row per stock change, oldest first, in the company's zone.
 * The SKU is the item's current one (movements keep only the name and unit); blank when the item
 * no longer exists or has none.
 */
export function historySheet(input: {
  movements: readonly ExportMovement[];
  skuByItem: ReadonlyMap<string, string>;
  timeZone: string;
}): ExportSheet {
  const rows = [...input.movements]
    .sort((a, b) => a.createdAtMs - b.createdAtMs)
    .map((m): ExportCell[] => [
      zonedDateTimeCell(m.createdAtMs, input.timeZone),
      text(m.itemName),
      text(input.skuByItem.get(m.itemId)),
      num(m.delta),
      num(m.previousQuantity),
      num(m.newQuantity),
      text(m.unit),
      text(m.confirmed ? 'Confirmed' : TYPE_LABELS[m.sourceType]),
      text(m.note),
      text(m.performedByName),
    ]);
  return { name: HISTORY_SHEET_NAME, columns: COLUMNS, rows };
}
