import { parseMoney, type ParsedMoney } from '../money/money';

/**
 * One cell as the readers hand it over (slice 2): text, an xlsx number, an xlsx boolean, an xlsx
 * date cell as its calendar date (`{ date: 'YYYY-MM-DD' }`), or nothing. Formulas are never
 * evaluated: a formula cell is its cached value, or nothing (§3).
 */
export type ImportCell = string | number | boolean | { date: string } | null;

/** The decimal separator the manager chose for the file (§6). */
export type DecimalSeparator = '.' | ',';

/**
 * An xlsx number as Excel shows it: 15 significant digits, so a stored 0.30000000000000004 reads
 * 0.3. This is Excel's own precision, not rounding what a person typed.
 */
const excelNumber = (value: number) => Number(value.toPrecision(15));

/** A cell as text, trimmed: '' for nothing; numbers in plain digits with a dot. */
export function cellText(cell: ImportCell): string {
  if (cell === null) return '';
  if (typeof cell === 'string') return cell.trim();
  if (typeof cell === 'boolean') return cell ? 'TRUE' : 'FALSE';
  if (typeof cell === 'number') return Number.isFinite(cell) ? plainDigits(excelNumber(cell)) : '';
  return cell.date;
}

export const isBlankCell = (cell: ImportCell) => cellText(cell) === '';

/** A finite number in plain digits, never "1e-7" or "1e+21". */
function plainDigits(value: number): string {
  const text = String(value);
  if (!/e/i.test(text)) return text;
  // toFixed switches to exponents from 1e21; whole numbers that large are exact as BigInt.
  if (Number.isInteger(value)) return BigInt(value).toString();
  const fixed = value.toFixed(20).replace(/\.?0+$/, '');
  return fixed === '-0' ? '0' : fixed;
}

export type ParsedNumber =
  | {
      ok: true;
      value: number;
      /** Digits after the decimal point, trailing zeros not counted: "2.50" has 1. */
      decimals: number;
    }
  | { ok: false };

/**
 * A number cell (quantities, minimums, number custom fields) in the chosen decimal style (§6).
 * Thousands separators only in that style, in groups of three ("1,234.5" with `.`; "1.234,5"
 * with `,`). A leading minus is kept: whether it is allowed is the field's rule. The digits after
 * the point are counted from the text, so "too many decimals" is decided on what was typed and
 * nothing is ever rounded. xlsx numbers carry no separator and are read as they are.
 */
export function parseImportNumber(cell: ImportCell, decimal: DecimalSeparator): ParsedNumber {
  if (typeof cell === 'number') {
    if (!Number.isFinite(cell)) return { ok: false };
    return digitsOf(plainDigits(excelNumber(cell)));
  }
  if (typeof cell !== 'string') return { ok: false };
  const text = cell.trim();
  const negative = text.startsWith('-');
  const body = negative ? text.slice(1) : text;
  const thousands = decimal === '.' ? ',' : '.';
  const [whole = '', fraction, ...rest] = body.split(decimal);
  if (rest.length > 0) return { ok: false };
  const grouped = whole.includes(thousands);
  if (grouped && !new RegExp(`^\\d{1,3}(\\${thousands}\\d{3})+$`).test(whole)) return { ok: false };
  const digits = grouped ? whole.split(thousands).join('') : whole;
  if (!/^\d*$/.test(digits) || (fraction !== undefined && !/^\d+$/.test(fraction))) {
    return { ok: false };
  }
  if (digits === '' && fraction === undefined) return { ok: false };
  return digitsOf(
    `${negative ? '-' : ''}${digits === '' ? '0' : digits}${fraction === undefined ? '' : `.${fraction}`}`,
  );
}

/** "-12.50" → −12.5 with 1 decimal; only plain digits reach here. */
function digitsOf(text: string): ParsedNumber {
  const fraction = text.split('.')[1] ?? '';
  const value = Number(text);
  if (!Number.isFinite(value)) return { ok: false };
  return {
    ok: true,
    value: Object.is(value, -0) ? 0 : value,
    decimals: fraction.replace(/0+$/, '').length,
  };
}

/**
 * The unit cost (D-136): whole minor units through the shared money helper, never floats. Text
 * is read in the chosen style; an xlsx number is read in plain digits.
 */
export function parseImportMoney(cell: ImportCell, decimal: DecimalSeparator): ParsedMoney {
  if (typeof cell === 'number') {
    if (!Number.isFinite(cell)) return { ok: false, problem: 'not_a_number' };
    return parseMoney(plainDigits(excelNumber(cell)), '.');
  }
  if (typeof cell !== 'string') return { ok: false, problem: 'not_a_number' };
  return parseMoney(cell, decimal);
}

const YES = new Set(['yes', 'true', '1', 'y']);
const NO = new Set(['no', 'false', '0', 'n']);

/** A yes/no custom value (§5.1): yes, no, true, false, 1, 0, y, n, in any case; or an xlsx boolean. */
export function parseYesNo(cell: ImportCell): boolean | undefined {
  if (typeof cell === 'boolean') return cell;
  const text = cellText(cell).toLowerCase();
  if (YES.has(text)) return true;
  if (NO.has(text)) return false;
  return undefined;
}

/**
 * A date custom value (§5.1): an xlsx date cell, or text `YYYY-MM-DD`, as the item form takes it:
 * the calendar date, stored as that day's UTC midnight (`{ date: epoch ms }`, D-080), so it reads
 * the same in any time zone. A date that doesn't exist (2026-02-30) is not a date.
 */
export function parseImportDate(cell: ImportCell): { date: number } | undefined {
  const text = typeof cell === 'object' && cell !== null ? cell.date : cellText(cell);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
  const ms = Date.parse(`${text}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== text) return undefined;
  return { date: ms };
}

/** "1,500" or "1.500": one separator and three digits after it, which either style reads. */
const AMBIGUOUS = /^-?\d{1,3}[.,]\d{3}$/;
/**
 * Values only one style reads: "2,5" and "1,2345" (a comma before other than three digits),
 * "1.234,5" (dot groups, then a comma) and "1.234.567" (dot groups only) are a decimal comma; the
 * mirror images are a decimal point.
 */
const COMMA_DECIMAL = [
  /^-?\d+,\d{1,2}$/,
  /^-?\d+,\d{4,}$/,
  /^-?\d{1,3}(\.\d{3})+,\d+$/,
  /^-?\d{1,3}(\.\d{3}){2,}$/,
];
const DOT_DECIMAL = [
  /^-?\d+\.\d{1,2}$/,
  /^-?\d+\.\d{4,}$/,
  /^-?\d{1,3}(,\d{3})+\.\d+$/,
  /^-?\d{1,3}(,\d{3}){2,}$/,
];

/**
 * Which decimal separator a file's number columns use (§6). `ask` with the first value that
 * could be read either way ("1,500"), or with the first of two that disagree: the screen then
 * asks, with nothing preselected. Otherwise the style the values show, or `.` when nothing tells.
 * Only text cells count: xlsx numbers carry no separator.
 */
export function decimalStyleOf(
  cells: readonly ImportCell[],
): { style: DecimalSeparator } | { ask: string } {
  let comma: string | undefined;
  let dot: string | undefined;
  for (const cell of cells) {
    if (typeof cell !== 'string') continue;
    const text = cell.trim();
    if (AMBIGUOUS.test(text)) return { ask: text };
    if (comma === undefined && COMMA_DECIMAL.some((re) => re.test(text))) comma = text;
    if (dot === undefined && DOT_DECIMAL.some((re) => re.test(text))) dot = text;
  }
  if (comma !== undefined && dot !== undefined) return { ask: comma };
  return { style: comma !== undefined ? ',' : '.' };
}
