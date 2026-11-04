import type { downloadImportReportInputSchema, runPreviewInputSchema } from '@pilotbin/shared';
import {
  boundedProblemReport,
  classifyImportRows,
  columnNames,
  companyDocSchema,
  customFieldIdOf,
  decimalStyleOf,
  IMPORT_DUPLICATE_ROWS_KEPT,
  IMPORT_OUTCOMES,
  IMPORT_PREVIEW_STALE_MS,
  IMPORT_REPORT_MAX_BYTES,
  IMPORT_ROW_DOC_MAX_BYTES,
  IMPORT_ROWS_PER_DOC,
  importPreviewRowSchema,
  importProblemsPath,
  importRowDocId,
  importRowsDocSchema,
  importSourcePath,
  importSummarySchema,
  mappingCanCreate,
  nameKey,
  normalizeImportRow,
  REFERENCE_KINDS,
  zonedDayKey,
  type ClassifiedImportRow,
  type DownloadImportReportResult,
  type FieldWithId,
  type ImportCell,
  type ImportConfig,
  type ImportExistingItem,
  type ImportJobDoc,
  type ImportPreviewRow,
  type ImportPreviewSummary,
  type ImportReference,
  type ImportRowsDoc,
  type ImportTarget,
  type NormalizedImportRow,
  type ReferenceKind,
  type RowProblem,
  type RunPreviewResult,
} from '@pilotbin/shared';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { reverifyAccessInTransaction, type CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { readPlanLimitsInTransaction } from '../../../core/plan-limits';
import { consumeCounter, readCounter, readRateLimitsInTransaction } from '../../../core/rate-limit';
import { companyCollection, companyDoc } from '../../../core/repo';
import { usageRef } from '../../../core/usage';
import {
  ImportReadError,
  importReadCaps,
  readImportSheet,
  type ImportReadCaps,
  type ImportSheetRow,
} from '../reader';
import { firestorePreviewReads, type PreviewReads } from '../repo/preview-reads';
import { firestoreRowDocs, type RowDocStore } from '../repo/row-docs';
import {
  idleExpired,
  jobRef,
  millis,
  previewCell,
  readJob,
  readLock,
  release,
  touch,
  defaultImportJobDeps,
  type ImportJobDeps,
} from './import-jobs';

/**
 * The preview (D-133 §6; slice 4, D-144). `runPreview` reads the chosen sheet again from Storage,
 * normalizes every row with the shared row reader, classifies it (New, Updated, No change,
 * Problem) against the items it can match, and stores the result: row documents grouped by
 * outcome, the problem report, and the summary on the job. **Nothing is written to items,
 * references or anything else of the company's.**
 *
 * - `quantityMode` is required by the input schema, with no default (§17 Q2).
 * - Blank cells keep what's there (§5.4); a duplicate in the file makes every copy a Problem.
 * - Each Updated row keeps the item's `version` and `quantity` at the preview (`baseVersion`,
 *   `baseQuantity`), which the commit compares (§7, "Changed meanwhile").
 * - Like a parse: a first transaction moves the job to `validating`, the work runs outside it, and
 *   a last transaction stores the result only if the job is still in that same preview.
 */
export interface PreviewDeps extends ImportJobDeps {
  reads: PreviewReads;
  rowDocs: RowDocStore;
  readSheet: typeof readImportSheet;
}

const defaultDeps: PreviewDeps = {
  ...defaultImportJobDeps,
  reads: firestorePreviewReads,
  rowDocs: firestoreRowDocs,
  readSheet: readImportSheet,
};

type PreviewInput = z.output<typeof runPreviewInputSchema>;

/** Targets read as numbers: the decimal question looks only at their cells (§6). */
const NUMBER_TARGETS: readonly ImportTarget[] = ['quantity', 'minQuantity', 'unitCost', 'decimals'];

interface Begun {
  job: ImportJobDoc;
  caps: ImportReadCaps;
  planRoom: number;
  startedAtMs: number;
}

export async function runPreview(
  context: CompanyContext,
  input: PreviewInput,
  deps: PreviewDeps = defaultDeps,
): Promise<RunPreviewResult> {
  const { jobId, config, requestId } = input;

  const begun = await db().runTransaction(
    async (tx): Promise<{ result: RunPreviewResult } | Begun> => {
      await reverifyAccessInTransaction(tx, context, 'write', deps.clock);
      const job = await readJob(tx, context, jobId);
      const lock = await readLock(tx, context);
      const nowMs = deps.clock.now().getTime();
      const limits = await readPlanLimitsInTransaction(tx, context);
      const usage = await tx.get(usageRef(context));
      const template =
        config.templateId === undefined
          ? undefined
          : await tx.get(companyCollection(context, 'importTemplates').doc(config.templateId));
      const max = (await readRateLimitsInTransaction(tx)).runPreviewPerHourPerUser;
      const counter = await readCounter(tx, 'runPreviewPerHourPerUser', context.uid, nowMs);
      const now = Timestamp.fromMillis(nowMs);

      if (idleExpired(job, nowMs)) {
        tx.update(jobRef(context, jobId), { status: 'expired', updatedAt: now });
        release(tx, context, lock, jobId);
        return { result: { jobId, status: 'expired' } };
      }
      // A retry of the request that made this preview: the same answer, counted once.
      if (job.status === 'preview_ready' && job.previewRequestId === requestId) {
        return {
          result: { jobId, status: job.status, ...(job.summary ? { summary: job.summary } : {}) },
        };
      }
      const stale =
        job.status === 'validating' &&
        (job.previewStartedAt === undefined ||
          nowMs - millis(job.previewStartedAt) > IMPORT_PREVIEW_STALE_MS);
      if (job.status !== 'needs_mapping' && job.status !== 'preview_ready' && !stale) {
        throw new AppError('IMPORT_NOT_READY', `status_${job.status}`);
      }
      // Fail closed until the project's config has the limit (seeded with slice 3, D-143).
      if (max === undefined) throw new AppError('INTERNAL', 'rate_limit_unconfigured');
      if (!(job.sheets ?? []).some((sheet) => sheet.name === config.sheetName)) {
        throw new AppError('INVALID_INPUT', 'sheet');
      }
      if (config.createNew && !mappingCanCreate(config.mapping)) {
        throw new AppError('IMPORT_MAPPING_INVALID', 'create_needs_name_and_unit');
      }
      if (template !== undefined && !template.exists) throw new AppError('ENTRY_NOT_FOUND');
      const itemCount: unknown = usage.get('itemCount');
      if (typeof itemCount !== 'number') throw new AppError('INTERNAL', 'usage_unreadable');

      consumeCounter(tx, counter, max);
      tx.update(jobRef(context, jobId), {
        status: 'validating',
        previewStartedAt: now,
        ...touch(tx, context, jobId, nowMs),
      });
      return {
        job,
        caps: importReadCaps(limits),
        planRoom: Math.max(0, limits.maxItems - itemCount),
        startedAtMs: nowMs,
      };
    },
  );
  if ('result' in begun) return begun.result;

  let prepared: Prepared;
  try {
    prepared = await prepare(context, jobId, config, begun, deps);
  } catch (error) {
    // The file or the mapping was refused: the job goes back to the Columns step, as it was.
    await revert(context, jobId, begun, deps);
    if (error instanceof ImportReadError) throw new AppError(error.code, error.reason);
    throw error;
  }

  await deps.rowDocs.replace(context, jobId, prepared.docs);
  const reportPath = importProblemsPath(context.companyId, jobId);
  if (prepared.report === null) await deps.files.remove([reportPath]);
  else await deps.files.save(reportPath, prepared.report, 'text/csv; charset=utf-8');

  return db().runTransaction(async (tx): Promise<RunPreviewResult> => {
    const job = await readJob(tx, context, jobId);
    // Cancelled meanwhile, or a later run took over: that one decides.
    if (!stillOurs(job, begun)) return { jobId, status: job.status };
    const nowMs = deps.clock.now().getTime();
    tx.update(jobRef(context, jobId), {
      status: 'preview_ready',
      config,
      summary: prepared.summary,
      previewAt: Timestamp.fromMillis(nowMs),
      previewRequestId: requestId,
      ...touch(tx, context, jobId, nowMs),
    });
    return { jobId, status: 'preview_ready', summary: prepared.summary };
  });
}

const stillOurs = (job: ImportJobDoc, begun: Begun) =>
  job.status === 'validating' &&
  job.previewStartedAt !== undefined &&
  millis(job.previewStartedAt) === begun.startedAtMs;

/** Back to the Columns step after a refusal: the earlier preview, if any, no longer stands. */
async function revert(context: CompanyContext, jobId: string, begun: Begun, deps: PreviewDeps) {
  await db().runTransaction(async (tx) => {
    const job = await readJob(tx, context, jobId);
    if (!stillOurs(job, begun)) return;
    tx.update(jobRef(context, jobId), {
      status: 'needs_mapping',
      summary: FieldValue.delete(),
      config: FieldValue.delete(),
      previewAt: FieldValue.delete(),
      previewRequestId: FieldValue.delete(),
      updatedAt: Timestamp.fromDate(deps.clock.now()),
    });
  });
}

interface Prepared {
  docs: Array<{ id: string; data: ImportRowsDoc }>;
  summary: ImportPreviewSummary;
  report: string | null;
}

/** Reads, normalizes and classifies the sheet, and builds what the preview stores. */
async function prepare(
  context: CompanyContext,
  jobId: string,
  config: ImportConfig,
  begun: Begun,
  deps: PreviewDeps,
): Promise<Prepared> {
  const bytes = await deps.files.read(importSourcePath(context.companyId, jobId));
  if (bytes === null) throw new AppError('UPLOAD_EXPIRED', 'no_file');
  const sheet = await deps.readSheet(bytes, {
    kind: begun.job.file.kind,
    caps: begun.caps,
    sheetName: config.sheetName,
  });
  const headers: ImportCell[] = [
    ...(sheet.rows.find((row) => row.rowNo === config.headerRow)?.cells ?? []),
  ];
  while (headers.length < sheet.columns) headers.push(null);
  const data = sheet.rows.filter((row) => row.rowNo > config.headerRow);
  if (data.length > begun.caps.rows) throw new AppError('IMPORT_TOO_MANY_ROWS', 'data_rows');
  if (Object.values(config.mapping).some((column) => column >= headers.length)) {
    throw new AppError('IMPORT_MAPPING_INVALID', 'column_outside_sheet');
  }
  const columns = columnNames(headers);

  const [company, fields] = await Promise.all([
    deps.reads.company(context),
    deps.reads.fields(context),
  ]);
  const normalized = data.map((row) =>
    normalizeImportRow(row.rowNo, row.cells, {
      mapping: config.mapping,
      columns,
      options: config,
      units: company.units,
      fields,
    }),
  );
  const existing = await matchable(context, config, normalized, deps.reads);
  const { references, referenceCounts } = await namedReferences(context, normalized, deps.reads);
  const { rows, summary } = classifyImportRows(normalized, {
    options: config,
    mapping: config.mapping,
    columns,
    units: company.units,
    fields,
    allowNegativeStock: company.allowNegativeStock,
    existing,
    references,
    referenceCounts,
  });

  const mappedColumns = [...new Set(Object.values(config.mapping))].sort((a, b) => a - b);
  const docs = rowDocuments(rows, data, mappedColumns);
  const report = boundedProblemReport({
    headers,
    rows: rows.map((row, i) => ({
      rowNo: row.rowNo,
      cells: data[i]?.cells ?? [],
      problems: row.problems,
    })),
    maxBytes: IMPORT_REPORT_MAX_BYTES,
  });
  const ask = decimalStyleOf(
    data.flatMap((row) => numberColumns(config, fields).map((column) => row.cells[column] ?? null)),
  );
  return {
    docs,
    report: summary.problem > 0 ? report.csv : null,
    summary: importSummarySchema.parse({
      new: summary.new,
      updated: summary.updated,
      unchanged: summary.unchanged,
      problem: summary.problem,
      quantityChanges: summary.quantityChanges,
      newReferences: summary.newReferences,
      docs: Object.fromEntries(
        IMPORT_OUTCOMES.map((outcome) => [
          outcome,
          docs.filter((doc) => doc.data.outcome === outcome).length,
        ]),
      ),
      rowsRead: data.length,
      columns,
      emptyFormulaCells: sheet.emptyFormulaCells,
      ...('ask' in ask ? { decimalAsk: ask.ask.slice(0, 40) } : {}),
      planRoom: begun.planRoom,
      reportRows: summary.problem > 0 ? report.rows : 0,
      reportTruncated: summary.problem > 0 && report.truncated,
    }),
  };
}

function numberColumns(config: ImportConfig, fields: readonly FieldWithId[]): number[] {
  const numberFields = new Set(fields.filter((f) => f.field.type === 'number').map((f) => f.id));
  return (Object.entries(config.mapping) as Array<[ImportTarget, number]>)
    .filter(([target]) => {
      const fieldId = customFieldIdOf(target);
      return fieldId === undefined ? NUMBER_TARGETS.includes(target) : numberFields.has(fieldId);
    })
    .map(([, column]) => column);
}

/**
 * The items the rows can match (§6): by SKU first; then by name for rows without a SKU, and, when
 * matching by name, for rows whose SKU matched nothing. Any status: an archived match is a
 * Problem, never a new item.
 */
async function matchable(
  context: CompanyContext,
  config: ImportConfig,
  rows: readonly NormalizedImportRow[],
  reads: PreviewReads,
): Promise<ImportExistingItem[]> {
  const skus = rows.flatMap((row) =>
    row.values.sku === undefined ? [] : [nameKey(row.values.sku)],
  );
  const bySku = await reads.items(context, 'skuLower', skus);
  const found = new Set(bySku.map(({ item }) => item.skuLower));
  const names = rows.flatMap((row) => {
    const { sku, name } = row.values;
    if (name === undefined) return [];
    const byName = sku === undefined || (config.matchKey === 'name' && !found.has(nameKey(sku)));
    return byName ? [nameKey(name)] : [];
  });
  const byName = await reads.items(context, 'nameLower', names);
  const items = new Map([...bySku, ...byName].map((entry) => [entry.id, entry]));
  // Costs are compared only when Unit cost is mapped (D-136): otherwise none is read.
  const costs =
    config.mapping['unitCost'] === undefined
      ? new Map<string, number>()
      : await reads.costs(context, [...items.keys()]);
  return [...items.values()].map(({ id, item }) => ({
    id,
    item,
    unitCostMinor: costs.get(id) ?? null,
  }));
}

async function namedReferences(
  context: CompanyContext,
  rows: readonly NormalizedImportRow[],
  reads: PreviewReads,
): Promise<{
  references: Record<ReferenceKind, ImportReference[]>;
  referenceCounts: Record<ReferenceKind, number>;
}> {
  const entries = await Promise.all(
    REFERENCE_KINDS.map(async (kind) => {
      const keys = rows.flatMap((row) => {
        const name = row.values[kind];
        return name === undefined ? [] : [nameKey(name)];
      });
      if (keys.length === 0) return [kind, [], 0] as const;
      const [found, total] = await Promise.all([
        reads.references(context, kind, keys),
        reads.referenceCount(context, kind),
      ]);
      return [kind, found, total] as const;
    }),
  );
  return {
    references: Object.fromEntries(entries.map(([kind, found]) => [kind, found])) as Record<
      ReferenceKind,
      ImportReference[]
    >,
    referenceCounts: Object.fromEntries(entries.map(([kind, , total]) => [kind, total])) as Record<
      ReferenceKind,
      number
    >,
  };
}

/** A problem as stored: "Also in rows …" keeps 20 row numbers, and the count of all of them. */
function storedProblem(problem: RowProblem): ImportPreviewRow['problems'][number] {
  if (problem.rows === undefined || problem.rows.length <= IMPORT_DUPLICATE_ROWS_KEPT) {
    return { ...problem };
  }
  return {
    ...problem,
    rows: problem.rows.slice(0, IMPORT_DUPLICATE_ROWS_KEPT),
    count: problem.rows.length,
  };
}

function storedRow(
  row: ClassifiedImportRow,
  sheetRow: ImportSheetRow | undefined,
  mappedColumns: readonly number[],
): ImportPreviewRow {
  return importPreviewRowSchema.parse({
    rowNo: row.rowNo,
    cells: mappedColumns.map((column) => ({
      column,
      value: previewCell(sheetRow?.cells[column] ?? null),
    })),
    ...(row.skipped === undefined ? {} : { skipped: true }),
    ...(row.itemId === undefined ? {} : { itemId: row.itemId }),
    ...(row.baseVersion === undefined ? {} : { baseVersion: row.baseVersion }),
    ...(row.baseQuantity === undefined ? {} : { baseQuantity: row.baseQuantity }),
    changes: row.changes,
    ...(row.write === undefined ? {} : { write: row.write }),
    problems: row.problems.map(storedProblem),
  });
}

const sizeOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

/**
 * Row documents by outcome, in file order: at most 50 rows each (the commit's unit, §7), and a
 * document closes early before it passes 700 KB (D-144: a row can carry long text).
 */
function rowDocuments(
  rows: readonly ClassifiedImportRow[],
  data: readonly ImportSheetRow[],
  mappedColumns: readonly number[],
): Array<{ id: string; data: ImportRowsDoc }> {
  const docs: Array<{ id: string; data: ImportRowsDoc }> = [];
  for (const outcome of IMPORT_OUTCOMES) {
    let current: ImportPreviewRow[] = [];
    let bytes = 0;
    const close = () => {
      if (current.length === 0) return;
      const index = docs.filter((doc) => doc.data.outcome === outcome).length;
      docs.push({
        id: importRowDocId(outcome, index),
        data: importRowsDocSchema.parse({ kind: 'rows', outcome, rows: current }),
      });
      current = [];
      bytes = 0;
    };
    rows.forEach((row, i) => {
      if (row.outcome !== outcome) return;
      const stored = storedRow(row, data[i], mappedColumns);
      const size = sizeOf(stored);
      if (current.length >= IMPORT_ROWS_PER_DOC || bytes + size > IMPORT_ROW_DOC_MAX_BYTES) close();
      current.push(stored);
      bytes += size;
    });
    close();
  }
  return docs;
}

// downloadImportReport -------------------------------------------------------------------------

type DownloadInput = z.output<typeof downloadImportReportInputSchema>;

/**
 * The problem report (§6, §17 Q10): returned in the response, never as a link. Class `read`, so a
 * read-only company can still download what its preview, or its commit, found (§9). After a
 * commit it is the final report (§7), which also lists rows changed meanwhile or not imported. Counted against
 * downloadImportReportPerHourPerUser and audited (`import.report_downloaded`).
 */
export async function downloadImportReport(
  context: CompanyContext,
  input: DownloadInput,
  deps: PreviewDeps = defaultDeps,
): Promise<DownloadImportReportResult> {
  const { jobId } = input;
  const csv = await deps.files.read(importProblemsPath(context.companyId, jobId));
  return db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'read', deps.clock);
    const job = await readJob(tx, context, jobId);
    const company = companyDocSchema.safeParse((await tx.get(companyDoc(context))).data());
    if (!company.success) throw new AppError('INTERNAL', 'company_unreadable');
    const nowMs = deps.clock.now().getTime();
    const max = (await readRateLimitsInTransaction(tx)).downloadImportReportPerHourPerUser;
    const counter = await readCounter(tx, 'downloadImportReportPerHourPerUser', context.uid, nowMs);
    if (max === undefined) throw new AppError('INTERNAL', 'rate_limit_unconfigured');
    // Refused only when there is no report: a clean preview's commit can still write one, with
    // its rows changed meanwhile or not imported (D-159 §9; it used to be refused then).
    if (csv === null) throw new AppError('ENTRY_NOT_FOUND');
    consumeCounter(tx, counter, max);
    deps.writeAudit(tx, context, {
      action: 'import.report_downloaded',
      targetType: 'import',
      targetId: jobId,
      summary: "Downloaded an import's problem report",
      metadata: { jobId, rows: job.result?.reportRows ?? job.summary?.reportRows ?? 0 },
      requestId: input.requestId,
    });
    return {
      fileName: `import-problems-${zonedDayKey(nowMs, company.data.timezone)}.csv`,
      csv: csv.toString('utf8'),
    };
  });
}
