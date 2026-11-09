import { zonedWallMs } from '../time/zoned';

/**
 * One cell of an export (D-173), as the xlsx writer takes it: text (never a formula), a number
 * (`money` shows the company's currency), or a date or date-and-time as Excel's serial number.
 * `null` is an empty cell.
 */
export type ExportCell =
  | null
  | { t: 'text'; v: string }
  | { t: 'number'; v: number; money?: true }
  | { t: 'date'; serial: number }
  | { t: 'datetime'; serial: number };

export interface ExportColumn {
  header: string;
  /** In Excel's character widths. */
  width: number;
}

export interface ExportSheet {
  name: string;
  columns: readonly ExportColumn[];
  rows: ExportCell[][];
}

const DAY_MS = 86_400_000;
/** 1970-01-01 in Excel's 1900 date system. */
const UNIX_EPOCH_SERIAL = 25_569;

export const text = (v: string | undefined): ExportCell =>
  v === undefined || v === '' ? null : { t: 'text', v };
export const num = (v: number | null | undefined): ExportCell =>
  v === null || v === undefined || !Number.isFinite(v) ? null : { t: 'number', v };
export const yesNo = (v: boolean): ExportCell => ({ t: 'text', v: v ? 'Yes' : 'No' });

/** A calendar date stored as UTC midnight (custom date fields), with no zone to apply. */
export function utcDateCell(ms: number): ExportCell {
  return { t: 'date', serial: Math.floor(ms / DAY_MS) + UNIX_EPOCH_SERIAL };
}

/** An instant as the company's clock shows it. */
export function zonedDateTimeCell(ms: number, timeZone: string): ExportCell {
  return { t: 'datetime', serial: zonedWallMs(ms, timeZone) / DAY_MS + UNIX_EPOCH_SERIAL };
}
