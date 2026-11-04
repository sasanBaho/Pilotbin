import { ORDER_LINK_MESSAGES, type OrderLinkProblem } from '../schemas/order-link';
import { MAX_REFERENCE_ENTRIES, type ReferenceKind } from '../schemas/reference-data';

/**
 * Row problems (§13): stored on a row, never thrown. The preview's codes, then the ones only a
 * commit finds. Each has a sentence naming the column it is about; the words never say "conflict"
 * or "error" (§2).
 */
export const ROW_PROBLEM_CODES = [
  'ROW_NAME_MISSING',
  'ROW_UNIT_MISSING',
  'ROW_UNIT_UNKNOWN',
  'ROW_UNIT_CHANGE',
  'ROW_NUMBER_INVALID',
  'ROW_TOO_PRECISE',
  'ROW_NEGATIVE',
  'ROW_TOO_LONG',
  'ROW_DUPLICATE_IN_FILE',
  'ROW_AMBIGUOUS_NAME',
  'ROW_ITEM_ARCHIVED',
  'ROW_SKU_TAKEN_ARCHIVED',
  'ROW_EXISTS',
  'ROW_NO_MATCH',
  'ROW_REF_UNKNOWN',
  'ROW_REF_ARCHIVED',
  'ROW_REF_LIMIT',
  'ROW_CUSTOM_INVALID',
  'ROW_REQUIRED_FIELD',
  'ROW_LINK_INVALID',
  'ROW_COST_INVALID',
  // At commit time (slice 5).
  'ROW_CHANGED',
  'ROW_STOCK_CHANGED',
  'ROW_SKU_TAKEN',
  'ROW_PLAN_LIMIT',
  /** The row's other changes applied; its cost was left as it was (D-136's 500 cap, D-153). */
  'ROW_COST_HISTORY_FULL',
] as const;
export type RowProblemCode = (typeof ROW_PROBLEM_CODES)[number];

/**
 * One problem on one row. `column` is the column as the screens name it ("Qty", "Qty (column
 * C)") or, for a problem about the row itself, absent. The other fields fill in the sentence.
 */
export interface RowProblem {
  code: RowProblemCode;
  column?: string;
  /** The cell's text, quoted back to the manager. */
  value?: string;
  /** ROW_TOO_PRECISE: the decimals allowed; ROW_TOO_LONG: the length allowed. */
  limit?: number;
  /** ROW_DUPLICATE_IN_FILE: the other rows; ROW_AMBIGUOUS_NAME: how many items. */
  rows?: number[];
  count?: number;
  kind?: ReferenceKind;
  /** ROW_NEGATIVE: which rule; ROW_LINK_INVALID: why; ROW_UNIT_CHANGE: unit or decimals. */
  reason?:
    | 'add'
    | 'stock'
    | 'starting'
    | 'minimum'
    | OrderLinkProblem
    | 'unit'
    | 'decimals'
    | 'select'
    | 'number'
    | 'date'
    | 'yesNo'
    | 'too_large'
    /** ROW_DUPLICATE_IN_FILE: the key the copies share (D-159). */
    | 'sku'
    | 'name';
}

const KIND_WORD: Record<ReferenceKind, [one: string, many: string]> = {
  category: ['Category', 'categories'],
  supplier: ['Supplier', 'suppliers'],
  location: ['Location', 'locations'],
};

/** "rows 4 and 9", "row 4", "rows 4, 9 and 12". */
function rowList(rows: readonly number[]): string {
  const text = rows.map(String);
  if (text.length <= 1) return `row ${text.join('')}`;
  return `rows ${text.slice(0, -1).join(', ')} and ${text.at(-1) ?? ''}`;
}

const quoted = (value: string | undefined) => (value === undefined ? '' : ` “${value}”`);

/**
 * "Same SKU (GL-1) as row 6. Neither row will be imported." (D-159): the key and value the copies
 * share, the other rows (20 kept; `count` is all of them), and that no copy is imported. A preview
 * stored before D-159 has no key or value: "Also in rows 4 and 9. …".
 */
function duplicateText(problem: RowProblem): string {
  const rows = problem.rows ?? [];
  const others = Math.max(problem.count ?? rows.length, rows.length);
  const where =
    others > rows.length
      ? `rows ${rows.map(String).join(', ')} and ${String(others - rows.length)} more`
      : rowList(rows);
  const key = problem.reason === 'sku' ? 'SKU' : problem.reason === 'name' ? 'name' : undefined;
  const what =
    key === undefined || problem.value === undefined
      ? `Also in ${where}.`
      : `Same ${key} (${problem.value}) as ${where}.`;
  return `${what} ${others === 1 ? 'Neither row' : 'None of these rows'} will be imported.`;
}

/** The sentence a screen and the problem report show for a problem (§6, §13). */
export function rowProblemText(problem: RowProblem): string {
  const column = problem.column ?? '';
  const value = quoted(problem.value);
  switch (problem.code) {
    case 'ROW_NAME_MISSING':
      return 'Name is empty; a new item needs one.';
    case 'ROW_UNIT_MISSING':
      return 'Unit is empty; a new item needs one.';
    case 'ROW_UNIT_UNKNOWN':
      return `${column}:${value} isn’t one of your units. Add it from an item’s Unit → Other first, then import again.`;
    case 'ROW_UNIT_CHANGE':
      return problem.reason === 'decimals'
        ? `${column}: decimals can’t change in an import.`
        : `${column}: units can’t change in an import.`;
    case 'ROW_NUMBER_INVALID':
      return problem.reason === 'too_large'
        ? `${column}:${value} is too large.`
        : `${column}:${value} isn’t a number.`;
    case 'ROW_TOO_PRECISE': {
      const limit = problem.limit ?? 0;
      return limit === 0
        ? `${column}:${value} has decimals, and this item is counted in whole numbers. Nothing is rounded.`
        : `${column}:${value} has more than ${String(limit)} decimal${limit === 1 ? '' : 's'}, which this item allows. Nothing is rounded.`;
    }
    case 'ROW_NEGATIVE':
      switch (problem.reason) {
        case 'add':
          return `${column}: Add only takes 0 or more; use Replace to lower stock.`;
        case 'stock':
          return `${column}: stock can’t go below 0 in this company.`;
        case 'starting':
          return `${column}: a new item can’t start below 0.`;
        default:
          return `${column} can’t be below 0.`;
      }
    case 'ROW_TOO_LONG':
      return `${column} is longer than ${String(problem.limit ?? 0)} characters.`;
    case 'ROW_DUPLICATE_IN_FILE':
      return duplicateText(problem);
    case 'ROW_AMBIGUOUS_NAME':
      return `${String(problem.count ?? 2)} items are called${value}; add a SKU to choose.`;
    case 'ROW_ITEM_ARCHIVED':
      return 'Archived; restore it first.';
    case 'ROW_SKU_TAKEN_ARCHIVED':
      return `${column}:${value} belongs to an archived item; restore it, or use another SKU.`;
    case 'ROW_EXISTS':
      return 'Already exists.';
    case 'ROW_NO_MATCH':
      return 'No item matches, and adding new items is off.';
    case 'ROW_REF_UNKNOWN':
      return `${KIND_WORD[problem.kind ?? 'category'][0]}${value} doesn’t exist.`;
    case 'ROW_REF_ARCHIVED':
      return `${KIND_WORD[problem.kind ?? 'category'][0]}${value} is archived.`;
    case 'ROW_REF_LIMIT': {
      const [one, many] = KIND_WORD[problem.kind ?? 'category'];
      return `${one}${value} would go past the limit of ${String(MAX_REFERENCE_ENTRIES)} ${many}.`;
    }
    case 'ROW_CUSTOM_INVALID':
      switch (problem.reason) {
        case 'select':
          return `${column}:${value} isn’t one of its choices.`;
        case 'date':
          return `${column}:${value} isn’t a date like 2026-11-01.`;
        case 'yesNo':
          return `${column}:${value} isn’t yes or no.`;
        default:
          return `${column}:${value} isn’t a number.`;
      }
    case 'ROW_REQUIRED_FIELD':
      return `${column} is required for new items.`;
    case 'ROW_LINK_INVALID': {
      const reason = problem.reason;
      const why =
        reason !== undefined && reason in ORDER_LINK_MESSAGES
          ? ORDER_LINK_MESSAGES[reason as OrderLinkProblem]
          : ORDER_LINK_MESSAGES.notHttps;
      return `${column}: ${why}`;
    }
    case 'ROW_COST_INVALID':
      return `${column} must be an amount like 12.50: 0 or more, at most 2 decimals, up to 1,000,000.00.`;
    case 'ROW_CHANGED':
      return 'Changed meanwhile: someone updated this item after the preview.';
    case 'ROW_STOCK_CHANGED':
      return 'Changed meanwhile: the stock changed after the preview.';
    case 'ROW_SKU_TAKEN':
      return `${column}:${value} is already used by another item.`;
    case 'ROW_PLAN_LIMIT':
      return 'Your plan has no room for more items.';
    case 'ROW_COST_HISTORY_FULL':
      return 'Cost not changed: this item’s cost history is full.';
  }
}
