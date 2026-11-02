import type { FieldWithId } from '../inventory/custom-values';
import { cellText, type ImportCell } from './cells';
import {
  customFieldIdOf,
  customTarget,
  IMPORT_FIELD_TARGETS,
  type ImportFieldTarget,
  type ImportMapping,
  type ImportTarget,
} from './targets';

/** The header row is looked for in the first 20 rows (§3). */
export const IMPORT_HEADER_SCAN_ROWS = 20;

/** A header as matched (§5.2): NFKC, lower case, punctuation and spaces removed. */
export function normalizeHeader(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]/gu, '');
}

/**
 * Header words for each target, English only for now (§5.2), already normalized. "description"
 * is Description, and becomes Name when nothing else is Name (`suggestMapping`).
 */
export const IMPORT_SYNONYMS: Readonly<Record<ImportFieldTarget, readonly string[]>> =
  Object.freeze({
    name: ['name', 'item', 'itemname', 'product', 'productname', 'title'],
    sku: ['sku', 'code', 'itemcode', 'productcode', 'partnumber', 'partno', 'articlenumber'],
    quantity: ['qty', 'quantity', 'onhand', 'qtyonhand', 'stock', 'instock', 'count'],
    unit: ['unit', 'units', 'uom', 'unitofmeasure'],
    decimals: ['decimals', 'precision'],
    minQuantity: [
      'min',
      'minimum',
      'minqty',
      'minquantity',
      'minstock',
      'reorderpoint',
      'reorderlevel',
    ],
    unitCost: ['cost', 'unitcost', 'costperunit', 'price', 'unitprice'],
    description: ['description', 'desc', 'details'],
    orderLink: ['orderlink', 'link', 'url', 'website', 'producturl', 'buylink'],
    category: ['category', 'group', 'type'],
    supplier: ['supplier', 'vendor', 'suppliername', 'vendorname'],
    location: ['location', 'bin', 'shelf', 'storage', 'place'],
  });

const SYNONYM_TARGET = new Map<string, ImportFieldTarget>(
  IMPORT_FIELD_TARGETS.flatMap((target) =>
    IMPORT_SYNONYMS[target].map((word): [string, ImportFieldTarget] => [word, target]),
  ),
);

/** The target a header names, by the synonym table; custom fields are matched by label first. */
function targetOfHeader(
  header: string,
  customByLabel: ReadonlyMap<string, string>,
): ImportTarget | undefined {
  const key = normalizeHeader(header);
  if (key === '') return undefined;
  const fieldId = customByLabel.get(key);
  return fieldId !== undefined ? customTarget(fieldId) : SYNONYM_TARGET.get(key);
}

const customLabels = (fields: readonly FieldWithId[]) =>
  new Map(
    fields
      .filter(({ field }) => field.status === 'active')
      .map(({ id, field }) => [normalizeHeader(field.label), id]),
  );

/** Whether a cell looks like a value rather than a heading: a number, a date or a boolean. */
const valueLike = (cell: ImportCell) =>
  typeof cell === 'number' ||
  typeof cell === 'boolean' ||
  (cell !== null && typeof cell === 'object') ||
  /^-?[\d.,]+$/.test(cellText(cell));

/**
 * The header row (§3, §14): the row in the first 20 with the most cells that name a target (custom
 * fields by label), then the most text cells that don't look like values; at least two filled
 * cells. Ties go to the earlier row. 0 when nothing qualifies. The manager can change it.
 */
export function detectHeaderRow(
  rows: readonly (readonly ImportCell[])[],
  fields: readonly FieldWithId[] = [],
): number {
  const byLabel = customLabels(fields);
  let best = { row: 0, score: -1 };
  rows.slice(0, IMPORT_HEADER_SCAN_ROWS).forEach((cells, row) => {
    const filled = cells.filter((cell) => cellText(cell) !== '');
    if (filled.length < 2) return;
    const named = filled.filter((cell) => targetOfHeader(cellText(cell), byLabel) !== undefined);
    const words = filled.filter((cell) => !valueLike(cell));
    const score = named.length * 100 + words.length;
    if (score > best.score) best = { row, score };
  });
  return best.score < 0 ? 0 : best.row;
}

/** "A", "B", … "Z", "AA": a column as a spreadsheet names it. */
export function columnLetter(index: number): string {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const rest = (n - 1) % 26;
    letters = String.fromCharCode(65 + rest) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

/**
 * Each column's name on the screens (§5.2): its header; "Column C" when blank; a header used
 * twice says which column, "Qty (column C)".
 */
export function columnNames(headers: readonly ImportCell[]): string[] {
  const texts = headers.map((cell) => cellText(cell));
  const counts = new Map<string, number>();
  for (const text of texts)
    counts.set(text.toLowerCase(), (counts.get(text.toLowerCase()) ?? 0) + 1);
  return texts.map((text, index) => {
    if (text === '') return `Column ${columnLetter(index)}`;
    return (counts.get(text.toLowerCase()) ?? 0) > 1
      ? `${text} (column ${columnLetter(index)})`
      : text;
  });
}

/**
 * A file's header signature (§5.2, §5.3): the normalized headers in order, hashed (two 32-bit
 * FNV-1a passes), so a template saved from one file is offered for the next with the same
 * columns. Pure and the same on server and web.
 */
export function headerSignature(headers: readonly ImportCell[]): string {
  const text = headers.map((cell) => normalizeHeader(cellText(cell))).join('\u001f');
  const fnv = (seed: number) => {
    let hash = seed >>> 0;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
  };
  return `h1-${fnv(0x811c9dc5)}${fnv(0x050c5d1f)}`;
}

export interface ImportTemplateMatch {
  id: string;
  mapping: ImportMapping;
  headerSignature: string;
}

export interface SuggestedMapping {
  mapping: ImportMapping;
  /** The targets filled by a suggestion (each marked "Suggested" on the screen). */
  suggested: ImportTarget[];
  /** Set when a saved template's signature matched: its mapping is offered first. */
  templateId?: string;
}

/**
 * The mapping to offer (§5.2), with no outside service (FR-IMP-04):
 * - a saved template whose signature matches wins (its columns and still-active custom fields);
 * - otherwise each column, left to right, takes the target its header names (custom fields by
 *   label, then the synonym table); a target already taken stays with the first column;
 * - "description" becomes Name when no column names Name.
 */
export function suggestMapping({
  headers,
  fields = [],
  templates = [],
}: {
  headers: readonly ImportCell[];
  fields?: readonly FieldWithId[];
  templates?: readonly ImportTemplateMatch[];
}): SuggestedMapping {
  const active = new Set(fields.filter((f) => f.field.status === 'active').map((f) => f.id));
  const signature = headerSignature(headers);
  const template = templates.find((t) => t.headerSignature === signature);
  if (template !== undefined) {
    const mapping: ImportMapping = {};
    for (const [target, column] of Object.entries(template.mapping) as [ImportTarget, number][]) {
      const fieldId = customFieldIdOf(target);
      if (column >= headers.length || (fieldId !== undefined && !active.has(fieldId))) continue;
      mapping[target] = column;
    }
    return { mapping, suggested: Object.keys(mapping) as ImportTarget[], templateId: template.id };
  }

  const byLabel = customLabels(fields);
  const mapping: ImportMapping = {};
  headers.forEach((cell, column) => {
    const target = targetOfHeader(cellText(cell), byLabel);
    if (target !== undefined && mapping[target] === undefined) mapping[target] = column;
  });
  if (mapping.name === undefined && mapping.description !== undefined) {
    mapping.name = mapping.description;
    delete mapping.description;
  }
  return { mapping, suggested: Object.keys(mapping) as ImportTarget[] };
}
