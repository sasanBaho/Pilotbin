import type { FieldWithId } from '../inventory/custom-values';
import { MAX_QUANTITY, isPrecision, type Precision } from '../quantity/precision';
import type { Unit } from '../schemas/common';
import { CUSTOM_TEXT_MAX, ITEM_NAME_MAX, REFERENCE_NAME_MAX, SKU_MAX } from '../schemas/inventory';
import { completeOrderLink, normalizeOrderLink } from '../schemas/order-link';
import type { ReferenceKind } from '../schemas/reference-data';
import {
  cellText,
  parseImportDate,
  parseImportMoney,
  parseImportNumber,
  parseYesNo,
  type ImportCell,
} from './cells';
import type { RowProblem } from './problems';
import {
  customFieldIdOf,
  IMPORT_TARGET_LABELS,
  type ImportMapping,
  type ImportOptions,
  type ImportTarget,
} from './targets';

/** A number as read from a cell: its value, its decimals (as typed) and its text. */
export interface ImportNumber {
  value: number;
  decimals: number;
  text: string;
}

/** A custom value as read from a cell; a select value is the option it names, active or not. */
export interface ImportCustomValue {
  value: string | number | boolean | { date: number };
  text: string;
  /** A select value naming an archived option: allowed only where the item already has it. */
  archivedOption?: boolean;
}

/**
 * One row's values, normalized (§5.1, §6). A blank cell leaves its key out: on an update that
 * means "keep what's there" (§5.4); an import never clears a field. Units are the company's own
 * label (matched ignoring case); category, supplier and location are names, resolved by
 * `classifyImportRows`.
 */
export interface ImportRowValues {
  name?: string;
  sku?: string;
  quantity?: ImportNumber;
  unit?: string;
  decimals?: Precision;
  minQuantity?: ImportNumber;
  unitCostMinor?: number;
  description?: string;
  orderLink?: string;
  category?: string;
  supplier?: string;
  location?: string;
  custom: Record<string, ImportCustomValue>;
}

export interface NormalizedImportRow {
  /** The row's number in the sheet, as the spreadsheet shows it. */
  rowNo: number;
  /** The cells as read, for the problem report. */
  cells: readonly ImportCell[];
  values: ImportRowValues;
  /** Problems found in the cells themselves; classification adds the rest. */
  problems: RowProblem[];
}

export interface ImportRowContext {
  mapping: ImportMapping;
  /** Each column's name as the screens show it (`columnNames`). */
  columns: readonly string[];
  options: Pick<ImportOptions, 'quantityMode' | 'decimalSeparator'>;
  units: readonly Unit[];
  /** The company's custom fields; only active ones are read. */
  fields: readonly FieldWithId[];
}

/** Single-line text (§5.1): NFKC, control and format characters dropped, whitespace collapsed. */
export const singleLine = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Multi-line text (the description): NFKC, line breaks kept, other control characters dropped. */
const multiLine = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === '\n' ? c : ''))
    .trim();

/**
 * Reads one row's mapped cells (§5.1, §6). Blank cells are left out; a cell that can't be read
 * is a problem naming its column, and its target is left out. Whether a number fits the item's
 * decimals, and every match, are decided by `classifyImportRows`, which knows the item.
 */
export function normalizeImportRow(
  rowNo: number,
  cells: readonly ImportCell[],
  context: ImportRowContext,
): NormalizedImportRow {
  const values: ImportRowValues = { custom: {} };
  const problems: RowProblem[] = [];
  const decimal = context.options.decimalSeparator;

  for (const [target, column] of Object.entries(context.mapping) as [ImportTarget, number][]) {
    const cell = cells[column] ?? null;
    const text = cellText(cell);
    if (text === '') continue;
    const name = context.columns[column] ?? IMPORT_TARGET_LABELS.name;
    const problem = (extra: Omit<RowProblem, 'column'>) => {
      problems.push({ column: name, ...extra });
    };
    const bounded = (raw: string, max: number) => {
      const clean = singleLine(raw);
      if (clean.length > max) {
        problem({ code: 'ROW_TOO_LONG', limit: max });
        return undefined;
      }
      return clean === '' ? undefined : clean;
    };
    const number = (): ImportNumber | undefined => {
      const parsed = parseImportNumber(cell, decimal);
      if (!parsed.ok) {
        problem({ code: 'ROW_NUMBER_INVALID', value: text });
        return undefined;
      }
      if (Math.abs(parsed.value) > MAX_QUANTITY) {
        problem({ code: 'ROW_NUMBER_INVALID', value: text, reason: 'too_large' });
        return undefined;
      }
      return { value: parsed.value, decimals: parsed.decimals, text };
    };

    const fieldId = customFieldIdOf(target);
    if (fieldId !== undefined) {
      const field = context.fields.find((f) => f.id === fieldId && f.field.status === 'active');
      if (field === undefined) continue;
      const custom = customValue(field, cell, text, decimal);
      if ('value' in custom) values.custom[fieldId] = custom.value;
      else if (custom.problem === 'too_long')
        problem({ code: 'ROW_TOO_LONG', limit: CUSTOM_TEXT_MAX });
      else problem({ code: 'ROW_CUSTOM_INVALID', value: text, reason: custom.problem });
      continue;
    }

    switch (target) {
      case 'name': {
        const value = bounded(text, ITEM_NAME_MAX);
        if (value !== undefined) values.name = value;
        break;
      }
      case 'sku': {
        const value = bounded(text, SKU_MAX);
        if (value !== undefined) values.sku = value;
        break;
      }
      case 'quantity': {
        // "Don't change quantities": the column isn't read at all (§6).
        if (context.options.quantityMode === 'ignore') break;
        const value = number();
        if (value !== undefined) values.quantity = value;
        break;
      }
      case 'unit': {
        const label = singleLine(text).toLowerCase();
        const unit = context.units.find((u) => u.label.toLowerCase() === label);
        if (unit === undefined) problem({ code: 'ROW_UNIT_UNKNOWN', value: singleLine(text) });
        else values.unit = unit.label;
        break;
      }
      case 'decimals': {
        const parsed = parseImportNumber(cell, decimal);
        if (parsed.ok && isPrecision(parsed.value)) values.decimals = parsed.value;
        else problem({ code: 'ROW_NUMBER_INVALID', value: text });
        break;
      }
      case 'minQuantity': {
        const value = number();
        if (value === undefined) break;
        if (value.value < 0) problem({ code: 'ROW_NEGATIVE', reason: 'minimum' });
        else values.minQuantity = value;
        break;
      }
      case 'unitCost': {
        // Whole minor units through the money helper (D-136): never floats, never rounded.
        const parsed = parseImportMoney(cell, decimal);
        if (parsed.ok) values.unitCostMinor = parsed.minor;
        else problem({ code: 'ROW_COST_INVALID', value: text });
        break;
      }
      case 'description': {
        const value = multiLine(text);
        if (value.length > 2000) problem({ code: 'ROW_TOO_LONG', limit: 2000 });
        else if (value !== '') values.description = value;
        break;
      }
      case 'orderLink': {
        // The item form's rules (D-097, D-114): completed, then checked as the server checks it.
        const link = normalizeOrderLink(completeOrderLink(text));
        if (link.ok) values.orderLink = link.href;
        else problem({ code: 'ROW_LINK_INVALID', value: text, reason: link.problem });
        break;
      }
      case 'category':
      case 'supplier':
      case 'location': {
        const value = bounded(text, REFERENCE_NAME_MAX);
        if (value !== undefined) values[target satisfies ReferenceKind] = value;
        break;
      }
    }
  }
  return { rowNo, cells, values, problems };
}

/** A custom field's value from its cell (§5.1), or why it can't be read. */
function customValue(
  { field }: FieldWithId,
  cell: ImportCell,
  text: string,
  decimal: ImportOptions['decimalSeparator'],
): { value: ImportCustomValue } | { problem: 'too_long' | 'number' | 'date' | 'yesNo' | 'select' } {
  switch (field.type) {
    case 'text': {
      const value = singleLine(text);
      return value.length > CUSTOM_TEXT_MAX ? { problem: 'too_long' } : { value: { value, text } };
    }
    case 'number': {
      const parsed = parseImportNumber(cell, decimal);
      return parsed.ok ? { value: { value: parsed.value, text } } : { problem: 'number' };
    }
    case 'date': {
      const parsed = parseImportDate(cell);
      return parsed === undefined ? { problem: 'date' } : { value: { value: parsed, text } };
    }
    case 'boolean': {
      const parsed = parseYesNo(cell);
      return parsed === undefined ? { problem: 'yesNo' } : { value: { value: parsed, text } };
    }
    case 'select': {
      // By option label, ignoring case; an archived option is allowed only where already used.
      const label = singleLine(text).toLowerCase();
      const option = (field.options ?? []).find((o) => o.label.toLowerCase() === label);
      if (option === undefined) return { problem: 'select' };
      return {
        value: {
          value: option.id,
          text,
          ...(option.status === 'archived' ? { archivedOption: true } : {}),
        },
      };
    }
  }
}
