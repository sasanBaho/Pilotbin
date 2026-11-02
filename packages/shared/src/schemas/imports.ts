import { z } from 'zod';

import {
  IMPORT_MAX_COLUMNS,
  IMPORT_MAX_FILE_MB,
  IMPORT_REFUSAL_CODES,
} from '../errors/import-codes';
import { IMPORT_HEADER_SCAN_ROWS } from '../import/headers';
import { importMappingSchema, importOptionsSchema } from '../import/targets';
import { requestIdSchema, timestampSchema, uidSchema } from './common';
import { companyIdSchema } from './ids';
import { autoIdSchema } from './inventory';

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
  nextDoc: count,
  docsTotal: count,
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
  summary: z.record(z.string().regex(/^[a-zA-Z]{1,40}$/), count).optional(),
  progress: importProgressSchema.optional(),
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
  committedAt: timestampSchema.optional(),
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
 * companies/{cid}/importJobs/{jobId}/rows/{docId}. Slice 3 writes the sheet previews; slice 4 adds
 * the row documents grouped by outcome (`create_0001`, …).
 */
export const importJobRowsDocSchema = importSheetPreviewDocSchema;

/**
 * companies/{cid}/importTemplates/{templateId}: a saved mapping (§5.3), managers read. Written by
 * slice 4's `saveImportTemplate`; never a quantity mode (§17 Q2).
 */
export const importTemplateDocSchema = z.strictObject({
  name: z.string().min(1).max(60),
  nameLower: z.string().min(1).max(60),
  mapping: importMappingSchema,
  headerSignature: z.string().min(1).max(128),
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
});
export type ImportJobState = z.infer<typeof importJobStateSchema>;
