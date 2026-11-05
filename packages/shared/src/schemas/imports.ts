import { z } from 'zod';

import {
  IMPORT_MAX_COLUMNS,
  IMPORT_MAX_FILE_MB,
  IMPORT_REFUSAL_CODES,
} from '../errors/import-codes';
import { IMPORT_HEADER_SCAN_ROWS } from '../import/headers';
import { ROW_PROBLEM_CODES } from '../import/problems';
import { importMappingSchema, importOptionsSchema } from '../import/targets';
import { MAX_REFERENCE_ENTRIES, REFERENCE_KINDS } from './reference-data';
import { requestIdSchema, timestampSchema, uidSchema } from './common';
import { companyIdSchema } from './ids';
import { autoIdSchema, REFERENCE_NAME_MAX } from './inventory';

/**
 * Excel/CSV import, the server side (Phase 7, D-133 §4, §10, §11; slice 3, D-143).
 * 1. createImportJob: the job, its upload intent and the company's import lock, in one transaction.
 * 2. The browser uploads the file to `importFiles/{cid}/{jobId}/source`; the Storage rule checks it
 *    against the intent (a manager, this user, unused, unexpired, size and content type).
 * 3. startParse: the intent is used up, the file read and checked (the slice 2 readers), and the
 *    sheets and their first rows stored for the Sheet step.
 * cancelImport ends a job before its commit and deletes its files.
 */

export const IMPORT_FILE_KINDS = ['xlsx', 'csv'] as const;
export type ImportFileKind = (typeof IMPORT_FILE_KINDS)[number];

/** The content type an upload must carry, fixed by the job's kind (the Storage rule checks it). */
export const IMPORT_CONTENT_TYPES = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
} as const satisfies Record<ImportFileKind, string>;

export const IMPORT_JOB_STATUSES = [
  'uploaded',
  'parsing',
  'needs_mapping',
  'validating',
  'preview_ready',
  'committing',
  /** A commit stopped cleanly (§7): read-only, the committer's role, or retries used up. */
  'paused',
  'completed',
  'completed_with_errors',
  'failed',
  'cancelled',
  'expired',
] as const;
export type ImportJobStatus = (typeof IMPORT_JOB_STATUSES)[number];

/** Before the commit: the job holds the lock until it ends or 24 hours pass with no activity. */
export const IMPORT_OPEN_STATUSES = [
  'uploaded',
  'parsing',
  'needs_mapping',
  'validating',
  'preview_ready',
] as const satisfies readonly ImportJobStatus[];

/** Ended: the lock is free, and nothing moves the job again. */
export const IMPORT_ENDED_STATUSES = [
  'completed',
  'completed_with_errors',
  'failed',
  'cancelled',
  'expired',
] as const satisfies readonly ImportJobStatus[];

export const isImportOpen = (status: ImportJobStatus) =>
  (IMPORT_OPEN_STATUSES as readonly ImportJobStatus[]).includes(status);
export const isImportEnded = (status: ImportJobStatus) =>
  (IMPORT_ENDED_STATUSES as readonly ImportJobStatus[]).includes(status);

/** An open job with no activity for this long expires and frees the lock (§11, §17 Q16). */
export const IMPORT_JOB_IDLE_MS = 24 * 60 * 60 * 1000;
/** Storage accepts the upload until then (as a photo's, D-094). */
export const IMPORT_UPLOAD_TTL_MS = 10 * 60 * 1000;
/** A parse that started this long ago and never finished (the function stopped) runs again. */
export const IMPORT_PARSE_STALE_MS = 150 * 1000;
/** The file's name is shown, never used in a path or a header (SECURITY §6.5). */
export const IMPORT_FILE_NAME_MAX = 120;
/** A sheet name longer than this is not from a spreadsheet program (Excel allows 31). */
export const IMPORT_SHEET_NAME_MAX = 100;
/** Preview cells are for the screens only, trimmed to this so 10 sheets fit their documents. */
export const IMPORT_PREVIEW_CELL_MAX = 150;
export const IMPORT_MAX_SHEETS = 50;
/** A saved mapping's name (§5.3). */
export const IMPORT_TEMPLATE_NAME_MAX = 60;
export const IMPORT_PREVIEW_SHEETS = 10;

/** The uploaded file, in a top-level folder so one lifecycle rule ages them out (§4). */
export function importSourcePath(companyId: string, jobId: string): string {
  return `importFiles/${companyId}/${jobId}/source`;
}

/** The problem report (slice 4); no client may read it (§10). */
export function importProblemsPath(companyId: string, jobId: string): string {
  return `importFiles/${companyId}/${jobId}/problems.csv`;
}

/** The preview document of a sheet: `sheet_0001` for the first (§4, D-143). */
export const importSheetDocId = (index: number) => `sheet_${String(index + 1).padStart(4, '0')}`;

/**
 * The file name as shown (§4): NFKC, control and format characters removed, whitespace
 * collapsed, at most 120 characters. Empty becomes "Untitled".
 */
export function cleanImportFileName(raw: string): string {
  const clean = raw
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean === '' ? 'Untitled' : Array.from(clean).slice(0, IMPORT_FILE_NAME_MAX).join('');
}

const count = z.number().int().min(0);
/** `headerSignature` of slice 1: `h1-` and 16 hex digits. */
const importHeaderSignatureSchema = z.string().regex(/^h1-[0-9a-f]{16}$/);
const importJobIdSchema = autoIdSchema;

/** A cell as the preview keeps it: the reader's value, with text trimmed for display. */
export const importPreviewCellSchema = z.union([
  z.string().max(IMPORT_PREVIEW_CELL_MAX),
  z.number(),
  z.boolean(),
  z.strictObject({ date: z.string().max(40) }),
  z.null(),
]);

/** One sheet as the Sheet step lists it. */
export const importSheetSummarySchema = z.strictObject({
  name: z.string().max(IMPORT_SHEET_NAME_MAX),
  /** Estimated from the sheet's own dimension; null when it has none (shown as unknown). */
  rows: count.nullable(),
  columns: count.nullable(),
  /** The detected header row, 1-based as the spreadsheet shows it; null without a preview. */
  headerRow: z.number().int().min(1).max(IMPORT_HEADER_SCAN_ROWS).nullable(),
  /** Formula cells with no stored value in the rows read, read as blank (D-142). */
  emptyFormulaCells: count,
  /** Its first rows are in `rows/sheet_{nnnn}` (the first 10 sheets). */
  previewed: z.boolean(),
});
export type ImportSheetSummary = z.infer<typeof importSheetSummarySchema>;

export const importProgressSchema = z.strictObject({
  /** The next row document to commit, an index into `importCommitDocIds` (create, then update). */
  nextDoc: count,
  docsTotal: count,
  /** New references created so far (they come first, in their own transactions, D-153). */
  references: count.optional(),
  applied: count,
  skipped: count,
  conflicts: count,
  failed: count,
  pausedReason: z.enum(['read_only', 'committer', 'retries']).optional(),
});

/** The config a preview ran with (§6); `quantityMode` is required, with no default (§17 Q2). */
export const importConfigSchema = importOptionsSchema.extend({
  sheetName: z.string().max(IMPORT_SHEET_NAME_MAX),
  headerRow: z.number().int().min(1).max(IMPORT_HEADER_SCAN_ROWS),
  mapping: importMappingSchema,
  templateId: autoIdSchema.optional(),
});
export type ImportConfig = z.infer<typeof importConfigSchema>;

/** Why a job failed: a refusal of §13, or an upload that never arrived. */
export const importFailureCodeSchema = z.enum([...IMPORT_REFUSAL_CODES, 'UPLOAD_EXPIRED']);

// The preview (§6; slice 4, D-144) -------------------------------------------------------------

/** A preview is valid this long; then Import asks for it again (IMPORT_EXPIRED, §6). */
export const IMPORT_PREVIEW_TTL_MS = 24 * 60 * 60 * 1000;
/** A preview that started this long ago and never finished runs again (as a parse, §4). */
export const IMPORT_PREVIEW_STALE_MS = 150 * 1000;
/** Row documents hold at most 50 rows (the commit's unit, §7) … */
export const IMPORT_ROWS_PER_DOC = 50;
/** … and stay well under Firestore's 1 MiB: a long row closes its document early (D-144). */
export const IMPORT_ROW_DOC_MAX_BYTES = 700_000;
/** The problem report is returned in the download's response (§17 Q10): at most 2 MB (D-144). */
export const IMPORT_REPORT_MAX_BYTES = 2 * 1024 * 1024;
/** A row's "Also in rows …" keeps this many row numbers; the count says the rest (D-144). */
export const IMPORT_DUPLICATE_ROWS_KEPT = 20;

export const IMPORT_OUTCOMES = ['new', 'updated', 'unchanged', 'problem'] as const;
export type ImportRowOutcome = (typeof IMPORT_OUTCOMES)[number];

/** Row documents are grouped by outcome (§6): an `__name__` range on one prefix pages a tab. */
export const IMPORT_ROW_DOC_PREFIX = {
  new: 'create',
  updated: 'update',
  unchanged: 'unchanged',
  problem: 'problem',
} as const satisfies Record<ImportRowOutcome, string>;

/** `create_0001` for the first document of New rows. */
export const importRowDocId = (outcome: ImportRowOutcome, index: number) =>
  `${IMPORT_ROW_DOC_PREFIX[outcome]}_${String(index + 1).padStart(4, '0')}`;

const diffValueSchema = z.union([z.string().max(4000), z.number(), z.boolean(), z.null()]);
const targetKeySchema = z.string().regex(/^[a-zA-Z]{1,40}$|^custom:[A-Za-z0-9]{20}$/);

export const importChangeSchema = z.union([
  z.strictObject({
    field: z.literal('quantity'),
    mode: z.literal('set'),
    from: z.number(),
    to: z.number(),
  }),
  z.strictObject({
    field: z.literal('quantity'),
    mode: z.literal('add'),
    from: z.number(),
    add: z.number(),
    to: z.number(),
  }),
  z.strictObject({ field: targetKeySchema, from: diffValueSchema, to: diffValueSchema }),
]);

const refWriteSchema = z.union([
  z.strictObject({ id: autoIdSchema }),
  z.strictObject({ create: z.string().min(1).max(REFERENCE_NAME_MAX) }),
]);

/** What a row writes at the commit (slice 5): a new item's every value, an update's changes. */
export const importWriteSchema = z.strictObject({
  name: z.string().max(200).optional(),
  sku: z.string().max(100).optional(),
  description: z.string().max(2000).optional(),
  orderLink: z.string().max(2048).optional(),
  unit: z.string().max(40).optional(),
  precision: z.number().int().min(0).max(3).optional(),
  minQuantity: z.number().optional(),
  unitCostMinor: z.number().int().min(0).optional(),
  refs: z.strictObject({
    category: refWriteSchema.optional(),
    supplier: refWriteSchema.optional(),
    location: refWriteSchema.optional(),
  }),
  custom: z.record(
    z.string().regex(/^[A-Za-z0-9]{20}$/),
    z.union([z.string().max(500), z.number(), z.boolean(), z.strictObject({ date: z.number() })]),
  ),
  quantity: z
    .union([
      z.strictObject({ mode: z.literal('set'), to: z.number() }),
      z.strictObject({ mode: z.literal('add'), add: z.number() }),
    ])
    .optional(),
});

export const importRowProblemSchema = z.strictObject({
  code: z.enum(ROW_PROBLEM_CODES),
  column: z.string().max(200).optional(),
  value: z.string().max(2001).optional(),
  limit: z.number().int().optional(),
  rows: z.array(z.number().int().min(1)).max(IMPORT_DUPLICATE_ROWS_KEPT).optional(),
  count: z.number().int().min(0).optional(),
  kind: z.enum(REFERENCE_KINDS).optional(),
  reason: z.string().max(40).optional(),
});

/**
 * What the commit did with a row (slice 5, D-153): applied (with any note, such as a cost left
 * unchanged), changed meanwhile (`conflict`), or not imported (`failed`), with the problem(s) the
 * final report and the result screen show.
 */
export const IMPORT_ROW_RESULTS = ['applied', 'conflict', 'failed'] as const;
export type ImportRowResultStatus = (typeof IMPORT_ROW_RESULTS)[number];
export const importRowResultSchema = z.strictObject({
  status: z.enum(IMPORT_ROW_RESULTS),
  problems: z.array(importRowProblemSchema).max(5).optional(),
  /** An applied row that left its item low or out: what `import.completed` lists (§8). */
  left: z
    .strictObject({
      itemName: z.string().max(120),
      quantity: z.number(),
      minQuantity: z.number().nullable(),
    })
    .optional(),
});
export type ImportRowResult = z.infer<typeof importRowResultSchema>;

/** One row of a row document: what the preview shows and what the commit writes. */
export const importPreviewRowSchema = z.strictObject({
  rowNo: z.number().int().min(1),
  /** The mapped columns' cells, trimmed for display (the report has them whole). */
  cells: z
    .array(
      z.strictObject({
        column: z
          .number()
          .int()
          .min(0)
          .max(IMPORT_MAX_COLUMNS - 1),
        value: importPreviewCellSchema,
      }),
    )
    .max(IMPORT_MAX_COLUMNS),
  skipped: z.literal(true).optional(),
  itemId: autoIdSchema.optional(),
  /** What the item was at the preview: the commit compares them (§7, Changed meanwhile). */
  baseVersion: z.number().int().min(1).optional(),
  baseQuantity: z.number().optional(),
  changes: z.array(importChangeSchema).max(200),
  write: importWriteSchema.optional(),
  problems: z.array(importRowProblemSchema).max(100),
  /** Set by the commit, in the same transaction as the row's writes (slice 5). */
  result: importRowResultSchema.optional(),
});
export type ImportPreviewRow = z.infer<typeof importPreviewRowSchema>;

/** companies/{cid}/importJobs/{jobId}/rows/{create|update|unchanged|problem}_{nnnn} (§6). */
export const importRowsDocSchema = z.strictObject({
  kind: z.literal('rows'),
  outcome: z.enum(IMPORT_OUTCOMES),
  rows: z.array(importPreviewRowSchema).min(1).max(IMPORT_ROWS_PER_DOC),
  /** Set by the commit (slice 5) once every row is applied. */
  committed: z.boolean().optional(),
});
export type ImportRowsDoc = z.infer<typeof importRowsDocSchema>;

const outcomeCounts = z.strictObject({
  new: count,
  updated: count,
  unchanged: count,
  problem: count,
});

/** What the preview found (§6), on the job: the counts the screens and the commit read. */
export const importSummarySchema = outcomeCounts.extend({
  /** Existing items whose stock changes (the confirm sheet's sentence); not new items. */
  quantityChanges: count,
  /** Names to create, by kind, in file order. */
  newReferences: z.strictObject(
    Object.fromEntries(
      REFERENCE_KINDS.map((kind) => [
        kind,
        z.array(z.string().max(REFERENCE_NAME_MAX)).max(MAX_REFERENCE_ENTRIES),
      ]),
    ) as Record<(typeof REFERENCE_KINDS)[number], z.ZodArray<z.ZodString>>,
  ),
  /** Row documents per outcome: `create_0001` … up to this many. */
  docs: outcomeCounts,
  /** Data rows read (after the header row). */
  rowsRead: count,
  /** Each column's name as the screens show it ("Qty (column C)"). */
  columns: z.array(z.string().max(200)).max(IMPORT_MAX_COLUMNS),
  emptyFormulaCells: count,
  /** The first value that reads either way ("1,500"): the screen asks, nothing preselected. */
  decimalAsk: z.string().max(40).optional(),
  /** How many more items the plan allows; Import stays off while `new` is above it (§17 Q8). */
  planRoom: count,
  /** Rows in the problem report, and whether it had to stop at its 2 MB. */
  reportRows: count,
  reportTruncated: z.boolean(),
});
export type ImportPreviewSummary = z.infer<typeof importSummarySchema>;

/** The result screen lists at most this many items left low or out, and rows not applied. */
export const IMPORT_RESULT_LIST_MAX = 20;

/**
 * What a finished commit did (D-159 §9), written on the job by the end's own transaction, so the
 * result screen reads it with the job (no row documents): the counts, the items it left low or
 * out (the event's list), and the first rows changed meanwhile or not imported, each with its
 * label (the Name cell, else the SKU) and its first problem; the problem report has them all.
 * `reportRows` is set once the final report is written.
 */
export const importJobResultSchema = z.strictObject({
  created: count,
  updated: count,
  changedMeanwhile: count,
  /** Not imported at the commit, plus the preview's problem rows (as `import.completed` says). */
  notImported: count,
  lowCount: count,
  outCount: count,
  items: z
    .array(
      z.strictObject({
        itemId: autoIdSchema,
        itemName: z.string().max(120),
        quantity: z.number(),
        minQuantity: z.number().nullable(),
      }),
    )
    .max(IMPORT_RESULT_LIST_MAX),
  notApplied: z
    .array(
      z.strictObject({
        rowNo: z.number().int().min(1),
        label: z.string().max(120).optional(),
        status: z.enum(['conflict', 'failed']),
        problem: importRowProblemSchema.optional(),
      }),
    )
    .max(IMPORT_RESULT_LIST_MAX),
  reportRows: count.optional(),
});
export type ImportJobResult = z.infer<typeof importJobResultSchema>;

/** companies/{cid}/importJobs/{jobId}: managers read; only the server writes (§10). */
export const importJobDocSchema = z.strictObject({
  status: z.enum(IMPORT_JOB_STATUSES),
  file: z.strictObject({
    name: z.string().min(1).max(IMPORT_FILE_NAME_MAX),
    /** As the browser declared it; the read checks the real bytes. */
    sizeBytes: z
      .number()
      .int()
      .min(1)
      .max(IMPORT_MAX_FILE_MB * 1024 * 1024),
    kind: z.enum(IMPORT_FILE_KINDS),
    /** What the bytes turned out to be (startParse). */
    format: z.enum(IMPORT_FILE_KINDS).optional(),
  }),
  sheets: z.array(importSheetSummarySchema).max(IMPORT_MAX_SHEETS).optional(),
  config: importConfigSchema.optional(),
  summary: importSummarySchema.optional(),
  /** The request that made the current preview: its retry returns it and counts nothing. */
  previewRequestId: requestIdSchema.optional(),
  previewStartedAt: timestampSchema.optional(),
  progress: importProgressSchema.optional(),
  /** Set when a commit finishes (D-159 §9). */
  result: importJobResultSchema.optional(),
  errorCode: importFailureCodeSchema.optional(),
  createdBy: uidSchema,
  createdByName: z.string().max(80).optional(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  /** An open job expires then (24 hours after its last step), and frees the lock. */
  expiresAt: timestampSchema,
  parseStartedAt: timestampSchema.optional(),
  parsedAt: timestampSchema.optional(),
  previewAt: timestampSchema.optional(),
  committedBy: uidSchema.optional(),
  /** The committer's name, for the movements and audit entries the tasks write (D-153). */
  committedByName: z.string().max(80).optional(),
  /** The commit's request: every movement and audit entry the commit writes carries it. */
  commitRequestId: requestIdSchema.optional(),
  /** 0 for the commit's chain of tasks, +1 per resume: a task of an older chain stops (D-153). */
  commitRound: z.number().int().min(0).max(1_000).optional(),
  committedAt: timestampSchema.optional(),
  /** The last time a task moved the commit on: a resume is offered after 15 minutes without. */
  progressAt: timestampSchema.optional(),
  pausedAt: timestampSchema.optional(),
  resumedBy: uidSchema.optional(),
  resumedAt: timestampSchema.optional(),
  completedAt: timestampSchema.optional(),
  cancelledBy: uidSchema.optional(),
  cancelledAt: timestampSchema.optional(),
});
export type ImportJobDoc = z.infer<typeof importJobDocSchema>;

/** companies/{cid}/importJobs/{jobId}/rows/sheet_{nnnn}: a sheet's first 20 rows (D-143). */
export const importSheetPreviewDocSchema = z.strictObject({
  kind: z.literal('sheet'),
  sheetIndex: z
    .number()
    .int()
    .min(0)
    .max(IMPORT_PREVIEW_SHEETS - 1),
  sheetName: z.string().max(IMPORT_SHEET_NAME_MAX),
  /** Rows with values only, by their row number; at most 50 cells each, from column A. */
  rows: z
    .array(
      z.strictObject({
        rowNo: z.number().int().min(1).max(IMPORT_HEADER_SCAN_ROWS),
        cells: z.array(importPreviewCellSchema).max(IMPORT_MAX_COLUMNS),
      }),
    )
    .max(IMPORT_HEADER_SCAN_ROWS),
});
export type ImportSheetPreviewDoc = z.infer<typeof importSheetPreviewDocSchema>;

/**
 * companies/{cid}/importJobs/{jobId}/rows/{docId}: the sheet previews (slice 3) and the row
 * documents grouped by outcome (`create_0001`, …; slice 4, D-144).
 */
export const importJobRowsDocSchema = z.discriminatedUnion('kind', [
  importSheetPreviewDocSchema,
  importRowsDocSchema,
]);

/**
 * companies/{cid}/importTemplates/{templateId}: a saved mapping (§5.3), managers read. Written by
 * slice 4's `saveImportTemplate`; never a quantity mode (§17 Q2).
 */
export const importTemplateDocSchema = z.strictObject({
  name: z.string().min(1).max(IMPORT_TEMPLATE_NAME_MAX),
  nameLower: z.string().min(1).max(IMPORT_TEMPLATE_NAME_MAX),
  mapping: importMappingSchema,
  headerSignature: importHeaderSignatureSchema,
  matchKey: z.enum(['sku', 'name']),
  createdBy: uidSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  lastUsedAt: timestampSchema.optional(),
});
export type ImportTemplateDoc = z.infer<typeof importTemplateDocSchema>;

/**
 * companies/{cid}/meta/importLock: one active import per company (§11). Server-only. The lock is
 * free when it names an ended job, or its `until` has passed.
 */
export const importLockDocSchema = z.strictObject({
  jobId: importJobIdSchema,
  until: timestampSchema,
});
export type ImportLockDoc = z.infer<typeof importLockDocSchema>;

/** companies/{cid}/uploadIntents/{jobId} for an import's file (§4); the ID is the job's. */
export const importUploadIntentDocSchema = z.strictObject({
  kind: z.literal('import_source'),
  jobId: importJobIdSchema,
  createdBy: uidSchema,
  createdAt: timestampSchema,
  expiresAt: timestampSchema,
  maxBytes: z
    .number()
    .int()
    .min(1)
    .max(IMPORT_MAX_FILE_MB * 1024 * 1024),
  contentType: z.enum([IMPORT_CONTENT_TYPES.xlsx, IMPORT_CONTENT_TYPES.csv]),
  used: z.boolean(),
  usedAt: timestampSchema.optional(),
});
export type ImportUploadIntentDoc = z.infer<typeof importUploadIntentDocSchema>;

// Callables ------------------------------------------------------------------------------------

export const createImportJobInputSchema = z.strictObject({
  companyId: companyIdSchema,
  requestId: requestIdSchema,
  /** For display only; cleaned on the server. */
  fileName: z.string().min(1).max(1000),
  sizeBytes: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  kind: z.enum(IMPORT_FILE_KINDS),
});
export type CreateImportJobInput = z.input<typeof createImportJobInputSchema>;

export const createImportJobResultSchema = z.strictObject({
  jobId: importJobIdSchema,
  status: z.enum(IMPORT_JOB_STATUSES),
  upload: z.strictObject({
    path: z.string().max(200),
    maxBytes: z.number().int(),
    contentType: z.enum([IMPORT_CONTENT_TYPES.xlsx, IMPORT_CONTENT_TYPES.csv]),
    /** Epoch milliseconds. */
    expiresAt: z.number().int(),
  }),
});
export type CreateImportJobResult = z.infer<typeof createImportJobResultSchema>;

const jobStepInputSchema = z.strictObject({
  companyId: companyIdSchema,
  jobId: importJobIdSchema,
  requestId: requestIdSchema,
});

export const startParseInputSchema = jobStepInputSchema;
export type StartParseInput = z.input<typeof startParseInputSchema>;
export const cancelImportInputSchema = jobStepInputSchema;
export type CancelImportInput = z.input<typeof cancelImportInputSchema>;

/** Where a job is now; the screens read the job document for the rest. */
export const importJobStateSchema = z.strictObject({
  jobId: importJobIdSchema,
  status: z.enum(IMPORT_JOB_STATUSES),
  errorCode: importFailureCodeSchema.optional(),
  /** During and after a commit: what it has done so far (D-153). */
  progress: importProgressSchema.optional(),
});
export type ImportJobState = z.infer<typeof importJobStateSchema>;

export const runPreviewInputSchema = z.strictObject({
  companyId: companyIdSchema,
  jobId: importJobIdSchema,
  requestId: requestIdSchema,
  /** The sheet, the header row, the mapping and every option; `quantityMode` has no default. */
  config: importConfigSchema,
});
export type RunPreviewInput = z.input<typeof runPreviewInputSchema>;

export const runPreviewResultSchema = z.strictObject({
  jobId: importJobIdSchema,
  status: z.enum(IMPORT_JOB_STATUSES),
  summary: importSummarySchema.optional(),
});
export type RunPreviewResult = z.infer<typeof runPreviewResultSchema>;

export const downloadImportReportInputSchema = jobStepInputSchema;
export type DownloadImportReportInput = z.input<typeof downloadImportReportInputSchema>;
export const downloadImportReportResultSchema = z.strictObject({
  /** `import-problems-YYYY-MM-DD.csv`, never the uploaded file's name (§11). */
  fileName: z.string().regex(/^import-problems-\d{4}-\d{2}-\d{2}\.csv$/),
  csv: z.string().max(IMPORT_REPORT_MAX_BYTES),
});
export type DownloadImportReportResult = z.infer<typeof downloadImportReportResultSchema>;

// The commit (§7; slice 5, D-153) ---------------------------------------------------------------

/** A task commits at most this many row documents (200 rows), one transaction each (§7). */
export const IMPORT_CHUNK_DOCS = 4;
/** New references are created first, at most this many per transaction (3 writes each). */
export const IMPORT_REFERENCES_PER_TRANSACTION = 100;
/** A commit with no progress for this long can be resumed: a lost task can't strand it (§7). */
export const IMPORT_COMMIT_STALL_MS = 15 * 60 * 1000;

/** The row documents a commit writes, in order: every New document, then every Updated one. */
export function importCommitDocIds(docs: { new: number; updated: number }): string[] {
  return [
    ...Array.from({ length: docs.new }, (_, i) => importRowDocId('new', i)),
    ...Array.from({ length: docs.updated }, (_, i) => importRowDocId('updated', i)),
  ];
}

export const commitImportInputSchema = jobStepInputSchema;
export type CommitImportInput = z.input<typeof commitImportInputSchema>;
export const resumeImportInputSchema = jobStepInputSchema;
export type ResumeImportInput = z.input<typeof resumeImportInputSchema>;

/**
 * What a chunk task carries: which company and job, and its place in the chain. Only Cloud Tasks
 * can invoke the task function; it trusts nothing here beyond the IDs' shape, and reads who
 * commits from the job.
 */
export const importChunkTaskSchema = z.strictObject({
  companyId: companyIdSchema,
  jobId: importJobIdSchema,
  /** The task's place in the chain: its deterministic ID is `imp-{jobId}-{n}` (§7). */
  n: z.number().int().min(0).max(100_000),
  /** A resume's chain, so its IDs never collide with the stalled chain's. */
  round: z.number().int().min(0).max(1_000),
});
export type ImportChunkTask = z.infer<typeof importChunkTaskSchema>;

// Templates (§5.3) -------------------------------------------------------------------------------

export const saveImportTemplateInputSchema = z.strictObject({
  companyId: companyIdSchema,
  requestId: requestIdSchema,
  /** Set to rename or remap a saved template; absent to save a new one. */
  templateId: autoIdSchema.optional(),
  name: z.string().trim().min(1).max(IMPORT_TEMPLATE_NAME_MAX),
  mapping: importMappingSchema,
  headerSignature: importHeaderSignatureSchema,
  matchKey: z.enum(['sku', 'name']),
});
export type SaveImportTemplateInput = z.input<typeof saveImportTemplateInputSchema>;
export const saveImportTemplateResultSchema = z.strictObject({ templateId: autoIdSchema });
export type SaveImportTemplateResult = z.infer<typeof saveImportTemplateResultSchema>;

export const deleteImportTemplateInputSchema = z.strictObject({
  companyId: companyIdSchema,
  requestId: requestIdSchema,
  templateId: autoIdSchema,
});
export type DeleteImportTemplateInput = z.input<typeof deleteImportTemplateInputSchema>;
export const deleteImportTemplateResultSchema = z.strictObject({ deleted: z.boolean() });
export type DeleteImportTemplateResult = z.infer<typeof deleteImportTemplateResultSchema>;
