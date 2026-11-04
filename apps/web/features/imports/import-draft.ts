import {
  decimalStyleOf,
  IMPORT_MAX_COLUMNS,
  IMPORT_OPTION_DEFAULTS,
  importMappingSchema,
  importOptionsSchema,
  mappingCanCreate,
  suggestMapping,
  type DecimalSeparator,
  type FieldWithId,
  type ImportCell,
  type ImportConfig,
  type ImportMapping,
  type ImportOptions,
  type ImportSheetPreviewDoc,
  type ImportTarget,
  type ImportTemplateMatch,
} from '@pilotbin/shared';
import { z } from 'zod';

/**
 * The choices made on Sheet, Columns and Options before a preview runs (D-159 §4). They live in
 * the page, and in sessionStorage per job so a reload keeps them; once a preview has run, the
 * job's stored config is the source. **No quantity mode** until the manager picks one (§17 Q2),
 * and the decimal question's answer only when given in this visit (§6: nothing preselected).
 */
export interface ImportDraft {
  sheetName: string;
  headerRow: number;
  mapping: ImportMapping;
  /** Targets still showing "Suggested": filled by `suggestMapping`, untouched since. */
  suggested: ImportTarget[];
  /** The saved mapping applied, when its headings matched. */
  templateId?: string;
  options: Omit<ImportOptions, 'quantityMode' | 'decimalSeparator'> & {
    quantityMode?: ImportOptions['quantityMode'];
  };
  decimalAnswer?: DecimalSeparator;
}

type SheetRows = ImportSheetPreviewDoc['rows'];

/** The header row's cells, padded to the sheet's columns, so every column can be chosen. */
export function headerCellsOf(
  rows: SheetRows,
  headerRow: number,
  columns: number | null,
): ImportCell[] {
  const cells: ImportCell[] = [...(rows.find((row) => row.rowNo === headerRow)?.cells ?? [])];
  const widest = Math.max(columns ?? 0, ...rows.map((row) => row.cells.length));
  const width = Math.min(widest, IMPORT_MAX_COLUMNS);
  while (cells.length < width) cells.push(null);
  return cells;
}

export function startDraft({
  sheetName,
  headerRow,
  headerCells,
  fields,
  templates = [],
}: {
  sheetName: string;
  headerRow: number;
  headerCells: readonly ImportCell[];
  fields: readonly FieldWithId[];
  templates?: readonly (ImportTemplateMatch & { name?: string })[];
}): ImportDraft {
  const suggestion = suggestMapping({ headers: headerCells, fields, templates });
  return {
    sheetName,
    headerRow,
    mapping: suggestion.mapping,
    suggested: suggestion.suggested,
    ...(suggestion.templateId === undefined ? {} : { templateId: suggestion.templateId }),
    options: { ...IMPORT_OPTION_DEFAULTS },
  };
}

/** A preview's config as a draft (Back from Preview); the decimal question asks again. */
export function draftFromConfig(config: ImportConfig): ImportDraft {
  const { sheetName, headerRow, mapping, templateId } = config;
  const { matchKey, existing, createNew, quantityMode, unknownRefs } = config;
  return {
    sheetName,
    headerRow,
    mapping: { ...mapping },
    suggested: [],
    ...(templateId === undefined ? {} : { templateId }),
    options: { matchKey, existing, createNew, quantityMode, unknownRefs },
  };
}

/** One target's column, or `null` for Don't import. A column is used once: it moves here. */
export function setTarget(
  draft: ImportDraft,
  target: ImportTarget,
  column: number | null,
): ImportDraft {
  const mapping: ImportMapping = {};
  for (const [key, value] of Object.entries(draft.mapping) as [ImportTarget, number][]) {
    if (key !== target && value !== column) mapping[key] = value;
  }
  if (column !== null) mapping[target] = column;
  return { ...draft, mapping, suggested: draft.suggested.filter((t) => t !== target) };
}

/** The mapping as the callables take it: only the targets that have a column. */
export function mappingRecord(mapping: ImportMapping): Record<string, number> {
  return Object.fromEntries(
    Object.entries(mapping).filter((entry): entry is [string, number] => entry[1] !== undefined),
  );
}

const NUMBER_TARGETS: readonly ImportTarget[] = ['quantity', 'minQuantity', 'unitCost', 'decimals'];

/**
 * The value to ask about ("1,500"), or null: the decimal style of the mapped number columns in
 * the sheet's first rows (`decimalStyleOf`). The server's preview can still ask, for a value
 * further down (`summary.decimalAsk`).
 */
export function decimalAskOf(
  rows: SheetRows,
  headerRow: number,
  mapping: ImportMapping,
  fields: readonly FieldWithId[],
  quantityMode?: ImportOptions['quantityMode'],
): string | null {
  const numberFields = fields.filter((f) => f.field.type === 'number').map((f) => `custom:${f.id}`);
  const columns = (Object.entries(mapping) as [ImportTarget, number][])
    // "Don't change quantities" never reads the quantity column (§6).
    .filter(([target]) => !(target === 'quantity' && quantityMode === 'ignore'))
    .filter(([target]) => NUMBER_TARGETS.includes(target) || numberFields.includes(target))
    .map(([, column]) => column);
  const cells = rows
    .filter((row) => row.rowNo > headerRow)
    .flatMap((row) => columns.map((column) => row.cells[column] ?? null));
  const style = decimalStyleOf(cells);
  return 'ask' in style ? style.ask : null;
}

/** The sample's own style when it doesn't ask; `.` when nothing tells. */
export function sampleSeparatorOf(rows: SheetRows, headerRow: number): DecimalSeparator {
  const style = decimalStyleOf(rows.filter((r) => r.rowNo > headerRow).flatMap((r) => r.cells));
  return 'style' in style ? style.style : '.';
}

export const IMPORT_DRAFT_MESSAGES = {
  matchColumn: 'Choose a column for Name or SKU.',
  quantityMode: 'Choose how quantities are imported.',
  decimals: 'Answer the question about decimals.',
} as const;

/** Why Run preview is off, or null. `ask` is the decimal question's value when it is asked. */
export function previewBlocker(draft: ImportDraft, ask: string | null): string | null {
  if (draft.mapping.name === undefined && draft.mapping.sku === undefined) {
    return IMPORT_DRAFT_MESSAGES.matchColumn;
  }
  if (draft.options.quantityMode === undefined) return IMPORT_DRAFT_MESSAGES.quantityMode;
  if (ask !== null && draft.decimalAnswer === undefined) return IMPORT_DRAFT_MESSAGES.decimals;
  return null;
}

/** The config `runPreview` gets; call it only when `previewBlocker` is null. */
export function configOf(draft: ImportDraft, sampleSeparator: DecimalSeparator): ImportConfig {
  const quantityMode = draft.options.quantityMode;
  if (quantityMode === undefined) throw new Error('No quantity mode chosen');
  return {
    sheetName: draft.sheetName,
    headerRow: draft.headerRow,
    mapping: mappingRecord(draft.mapping),
    ...draft.options,
    quantityMode,
    createNew: draft.options.createNew && mappingCanCreate(draft.mapping),
    decimalSeparator: draft.decimalAnswer ?? sampleSeparator,
    ...(draft.templateId === undefined ? {} : { templateId: draft.templateId }),
  };
}

const storedDraftSchema = z.strictObject({
  sheetName: z.string().max(200),
  headerRow: z.number().int().min(1).max(20),
  mapping: importMappingSchema,
  suggested: z.array(z.string().max(80)).max(200),
  templateId: z
    .string()
    .regex(/^[A-Za-z0-9]{20}$/)
    .optional(),
  options: importOptionsSchema.omit({ decimalSeparator: true }).partial({ quantityMode: true }),
  decimalAnswer: z.enum(['.', ',']).optional(),
});

const draftKey = (jobId: string) => `pilotbin.importDraft.${jobId}`;

/** The draft kept for this job, or null (none, unreadable, or storage blocked). */
export function loadDraft(jobId: string): ImportDraft | null {
  try {
    const raw = sessionStorage.getItem(draftKey(jobId));
    if (raw === null) return null;
    const parsed = storedDraftSchema.safeParse(JSON.parse(raw));
    return parsed.success ? (parsed.data as ImportDraft) : null;
  } catch {
    return null;
  }
}

export function saveDraft(jobId: string, draft: ImportDraft): void {
  try {
    sessionStorage.setItem(draftKey(jobId), JSON.stringify(draft));
  } catch {
    // Storage blocked: a reload starts from the suggestions again.
  }
}

const answered = new Map<string, DecimalSeparator>();
const answerKey = (jobId: string) => `pilotbin.importDecimal.${jobId}`;

/**
 * The decimal question's answer a preview ran with (D-159 §5.5). The server's `decimalAsk` stays
 * set whatever the answer, so Import asks for one given in this visit: kept per job in
 * sessionStorage, and in memory when storage is blocked.
 */
export function rememberDecimalAnswer(jobId: string, separator: DecimalSeparator): void {
  answered.set(jobId, separator);
  try {
    sessionStorage.setItem(answerKey(jobId), separator);
  } catch {
    // Storage blocked: this visit still remembers it.
  }
}

/** Whether the preview's separator was the manager's answer in this visit. */
export function decimalAnsweredFor(jobId: string, separator: DecimalSeparator): boolean {
  if (answered.get(jobId) === separator) return true;
  try {
    return sessionStorage.getItem(answerKey(jobId)) === separator;
  } catch {
    return false;
  }
}
