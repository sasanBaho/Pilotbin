import type {
  cancelImportInputSchema,
  createImportJobInputSchema,
  startParseInputSchema,
} from '@pilotbin/shared';
import {
  cleanImportFileName,
  IMPORT_CONTENT_TYPES,
  IMPORT_JOB_IDLE_MS,
  IMPORT_PARSE_STALE_MS,
  IMPORT_PREVIEW_CELL_MAX,
  IMPORT_UPLOAD_TTL_MS,
  importJobDocSchema,
  importLockDocSchema,
  importProblemsPath,
  importSheetDocId,
  importSheetPreviewDocSchema,
  importSourcePath,
  importUploadIntentDocSchema,
  isImportEnded,
  isImportOpen,
  systemClock,
  uploadIntentDocSchema,
  type Clock,
  type CreateImportJobResult,
  type ImportCell,
  type ImportJobDoc,
  type ImportJobState,
  type ImportLockDoc,
  type ImportSheetSummary,
  type ImportUploadIntentDoc,
} from '@pilotbin/shared';
import * as logger from 'firebase-functions/logger';
import { Timestamp, type DocumentReference, type Transaction } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { writeAudit as defaultWriteAudit } from '../../../core/audit';
import { reverifyAccessInTransaction, type CompanyContext } from '../../../core/company-context';
import { deriveRequestDocId } from '../../../core/derived-id';
import { AppError } from '../../../core/errors';
import { readPlanLimitsInTransaction } from '../../../core/plan-limits';
import { consumeCounter, readCounter, readRateLimitsInTransaction } from '../../../core/rate-limit';
import { companyCollection } from '../../../core/repo';
import {
  ImportReadError,
  importReadCaps,
  inspectImportFile,
  PREVIEW_SHEETS,
  type ImportFileOverview,
  type ImportReadCaps,
} from '../reader';
import { storageImportFiles, type ImportFiles } from '../repo/import-files';

/**
 * Import jobs, upload and parse (D-133 §4, §9, §11; slice 3, D-143). Managers only (`import_data`,
 * class `write`), every step re-checked inside its transaction.
 *
 * One active import per company: `meta/importLock` names the job holding it. It is taken by
 * createImportJob and released when the job fails, is cancelled or expires (24 hours with no
 * activity; every step moves `expiresAt` and the lock's `until` on). A job's status only ever
 * moves inside a transaction that reads it first.
 */
export interface ImportJobDeps {
  clock: Clock;
  files: ImportFiles;
  inspect: typeof inspectImportFile;
  writeAudit: typeof defaultWriteAudit;
}

export const defaultImportJobDeps: ImportJobDeps = {
  clock: systemClock,
  files: storageImportFiles,
  inspect: inspectImportFile,
  writeAudit: defaultWriteAudit,
};

/** The job's ID: from (company, user, requestId), so a retry finds its job (D-073). */
export function importJobIdFor(context: CompanyContext, requestId: string): string {
  return deriveRequestDocId(context, 'import', requestId);
}

export const jobRef = (context: CompanyContext, jobId: string): DocumentReference =>
  companyCollection(context, 'importJobs').doc(jobId);
const intentRef = (context: CompanyContext, jobId: string): DocumentReference =>
  companyCollection(context, 'uploadIntents').doc(jobId);
export const lockRef = (context: CompanyContext): DocumentReference =>
  companyCollection(context, 'meta').doc('importLock');
const previewRef = (context: CompanyContext, jobId: string, index: number): DocumentReference =>
  jobRef(context, jobId).collection('rows').doc(importSheetDocId(index));

export const stateOf = (jobId: string, job: ImportJobDoc): ImportJobState => ({
  jobId,
  status: job.status,
  ...(job.errorCode === undefined ? {} : { errorCode: job.errorCode }),
  ...(job.progress === undefined ? {} : { progress: job.progress }),
});

function parseJob(data: unknown): ImportJobDoc {
  const parsed = importJobDocSchema.safeParse(data);
  if (!parsed.success) throw new AppError('INTERNAL', 'job_unreadable');
  return parsed.data;
}

export async function readJob(tx: Transaction, context: CompanyContext, jobId: string) {
  const snapshot = await tx.get(jobRef(context, jobId));
  // Another company's job, or a made-up ID: this company has none by that ID.
  if (!snapshot.exists) throw new AppError('ENTRY_NOT_FOUND');
  return parseJob(snapshot.data());
}

async function readIntent(
  tx: Transaction,
  context: CompanyContext,
  jobId: string,
): Promise<ImportUploadIntentDoc | null> {
  const snapshot = await tx.get(intentRef(context, jobId));
  if (!snapshot.exists) return null;
  const parsed = uploadIntentDocSchema.safeParse(snapshot.data());
  if (!parsed.success || parsed.data.kind !== 'import_source') {
    throw new AppError('INTERNAL', 'intent_unreadable');
  }
  return parsed.data;
}

export async function readLock(
  tx: Transaction,
  context: CompanyContext,
): Promise<ImportLockDoc | null> {
  const snapshot = await tx.get(lockRef(context));
  if (!snapshot.exists) return null;
  const parsed = importLockDocSchema.safeParse(snapshot.data());
  if (!parsed.success) throw new AppError('INTERNAL', 'lock_unreadable');
  return parsed.data;
}

export const millis = (value: unknown) => (value as Timestamp).toMillis();

/** An open job past its 24 hours of no activity has expired (§11). */
export const idleExpired = (job: ImportJobDoc, nowMs: number) =>
  isImportOpen(job.status) && millis(job.expiresAt) <= nowMs;

/** Every step moves the job's 24 hours on, and the lock with it. */
export function touch(tx: Transaction, context: CompanyContext, jobId: string, nowMs: number) {
  const until = Timestamp.fromMillis(nowMs + IMPORT_JOB_IDLE_MS);
  tx.set(lockRef(context), importLockDocSchema.parse({ jobId, until }));
  return { updatedAt: Timestamp.fromMillis(nowMs), expiresAt: until };
}

/** Frees the lock if this job holds it; another job's lock is never touched. */
export function release(
  tx: Transaction,
  context: CompanyContext,
  lock: ImportLockDoc | null,
  jobId: string,
) {
  if (lock?.jobId === jobId) tx.delete(lockRef(context));
}

// createImportJob ------------------------------------------------------------------------------

type CreateInput = z.output<typeof createImportJobInputSchema>;

const uploadOf = (
  context: CompanyContext,
  jobId: string,
  intent: ImportUploadIntentDoc,
): CreateImportJobResult['upload'] => ({
  path: importSourcePath(context.companyId, jobId),
  maxBytes: intent.maxBytes,
  contentType: intent.contentType,
  expiresAt: millis(intent.expiresAt),
});

/**
 * A new import (§4 step 1): the job, its upload intent and the lock, in one transaction. Counted
 * against createImportJobPerHourPerUser; the same requestId again returns the same job and counts
 * nothing. Refused with IMPORT_IN_PROGRESS (naming the open job) while another import holds the
 * lock, and IMPORT_FILE_TOO_LARGE over the plan's cap.
 */
export async function createImportJob(
  context: CompanyContext,
  input: CreateInput,
  deps: ImportJobDeps = defaultImportJobDeps,
): Promise<CreateImportJobResult> {
  const jobId = importJobIdFor(context, input.requestId);
  return db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'write', deps.clock);
    const existing = await tx.get(jobRef(context, jobId));
    if (existing.exists) {
      const job = parseJob(existing.data());
      const intent = await readIntent(tx, context, jobId);
      if (intent === null) throw new AppError('INTERNAL', 'intent_missing');
      return { jobId, status: job.status, upload: uploadOf(context, jobId, intent) };
    }

    const nowMs = deps.clock.now().getTime();
    const lock = await readLock(tx, context);
    let lockedJob: ImportJobDoc | null = null;
    if (lock !== null) {
      const snapshot = await tx.get(jobRef(context, lock.jobId));
      lockedJob = snapshot.exists ? parseJob(snapshot.data()) : null;
    }
    const caps = importReadCaps(await readPlanLimitsInTransaction(tx, context));
    const max = (await readRateLimitsInTransaction(tx)).createImportJobPerHourPerUser;
    // Fail closed until the project's config has the limit (seed --set rateLimits, D-143).
    if (max === undefined) throw new AppError('INTERNAL', 'rate_limit_unconfigured');

    // The lock holds while its job hasn't ended and is still active: open within its 24 hours,
    // or committing or paused, which only their own end releases (slice 5).
    if (lock !== null && lockedJob !== null && !isImportEnded(lockedJob.status)) {
      const held = isImportOpen(lockedJob.status) ? millis(lock.until) > nowMs : true;
      if (held) throw new AppError('IMPORT_IN_PROGRESS', 'lock_held', { jobId: lock.jobId });
    }
    if (input.sizeBytes > caps.fileBytes) throw new AppError('IMPORT_FILE_TOO_LARGE', 'declared');
    const counter = await readCounter(tx, 'createImportJobPerHourPerUser', context.uid, nowMs);

    // Writes, after every read.
    consumeCounter(tx, counter, max);
    if (lock !== null && lockedJob !== null && isImportOpen(lockedJob.status)) {
      // Its 24 hours passed: it expires, and its lock is taken over below.
      tx.update(jobRef(context, lock.jobId), {
        status: 'expired',
        updatedAt: Timestamp.fromMillis(nowMs),
      });
    }
    const now = Timestamp.fromMillis(nowMs);
    const intent = importUploadIntentDocSchema.parse({
      kind: 'import_source',
      jobId,
      createdBy: context.uid,
      createdAt: now,
      expiresAt: Timestamp.fromMillis(nowMs + IMPORT_UPLOAD_TTL_MS),
      maxBytes: caps.fileBytes,
      contentType: IMPORT_CONTENT_TYPES[input.kind],
      used: false,
    });
    tx.create(intentRef(context, jobId), intent);
    tx.create(
      jobRef(context, jobId),
      importJobDocSchema.parse({
        status: 'uploaded',
        file: {
          name: cleanImportFileName(input.fileName),
          sizeBytes: input.sizeBytes,
          kind: input.kind,
        },
        createdBy: context.uid,
        ...(context.displayName === null
          ? {}
          : { createdByName: context.displayName.slice(0, 80) }),
        createdAt: now,
        ...touch(tx, context, jobId, nowMs),
      }),
    );
    return { jobId, status: 'uploaded', upload: uploadOf(context, jobId, intent) };
  });
}

// startParse -----------------------------------------------------------------------------------

type JobStepInput = z.output<typeof startParseInputSchema>;

/** A preview cell for the screens: the reader's value, text trimmed to 150 characters. */
export function previewCell(cell: ImportCell): ImportCell {
  if (typeof cell !== 'string') return cell;
  const chars = Array.from(cell);
  return chars.length > IMPORT_PREVIEW_CELL_MAX
    ? chars.slice(0, IMPORT_PREVIEW_CELL_MAX).join('')
    : cell;
}

function sheetSummaries(overview: ImportFileOverview): ImportSheetSummary[] {
  return overview.sheets.map((sheet) => ({
    name: sheet.name,
    rows: sheet.rows,
    columns: sheet.columns,
    headerRow: sheet.headerRow === null ? null : sheet.headerRow + 1,
    emptyFormulaCells: sheet.emptyFormulaCells,
    previewed: sheet.preview !== null,
  }));
}

function previewDocs(overview: ImportFileOverview) {
  return overview.sheets.slice(0, PREVIEW_SHEETS).flatMap((sheet, sheetIndex) =>
    sheet.preview === null
      ? []
      : [
          importSheetPreviewDocSchema.parse({
            kind: 'sheet',
            sheetIndex,
            sheetName: sheet.name,
            rows: sheet.preview.flatMap((cells, i) =>
              cells.length === 0 ? [] : [{ rowNo: i + 1, cells: cells.map(previewCell) }],
            ),
          }),
        ],
  );
}

type ParseOutcome =
  | { ok: true; overview: ImportFileOverview }
  | { ok: false; code: ImportJobDoc['errorCode'] & string; reason: string };

/** Reads and checks the file (§3); a refusal is the job's outcome, anything else throws. */
async function parseFile(
  context: CompanyContext,
  jobId: string,
  job: ImportJobDoc,
  caps: ImportReadCaps,
  deps: ImportJobDeps,
): Promise<ParseOutcome> {
  const bytes = await deps.files.read(importSourcePath(context.companyId, jobId));
  if (bytes === null) return { ok: false, code: 'UPLOAD_EXPIRED', reason: 'no_file' };
  try {
    return { ok: true, overview: await deps.inspect(bytes, { kind: job.file.kind, caps }) };
  } catch (error) {
    if (error instanceof ImportReadError) {
      return { ok: false, code: error.code, reason: error.reason };
    }
    throw error;
  }
}

/**
 * Reads the uploaded file (§4 step 3). In a first transaction the job must be `uploaded` with its
 * file there: the intent is used up (Storage refuses the path from then on) and the job is
 * `parsing`. The file is read outside it (60 s budget), and a second transaction stores the
 * sheets and their first rows (`needs_mapping`), or the refusal (`failed`, the lock freed and the
 * file deleted). Calling it again returns the job's state; a parse that stopped midway (the
 * function ended) runs again after 150 seconds.
 */
export async function startParse(
  context: CompanyContext,
  input: JobStepInput,
  deps: ImportJobDeps = defaultImportJobDeps,
): Promise<ImportJobState> {
  const { jobId } = input;
  const sourcePath = importSourcePath(context.companyId, jobId);
  // Looked at first, outside the transaction: the upload must be there before the intent is used.
  const uploaded = (await deps.files.size(sourcePath)) !== null;

  const begun = await db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'write', deps.clock);
    const job = await readJob(tx, context, jobId);
    const nowMs = deps.clock.now().getTime();
    const intent = job.status === 'uploaded' ? await readIntent(tx, context, jobId) : null;
    const lock = await readLock(tx, context);
    const caps = importReadCaps(await readPlanLimitsInTransaction(tx, context));
    const now = Timestamp.fromMillis(nowMs);

    if (idleExpired(job, nowMs)) {
      tx.update(jobRef(context, jobId), { status: 'expired', updatedAt: now });
      release(tx, context, lock, jobId);
      const state: ImportJobState = { jobId, status: 'expired' };
      return { state };
    }
    const stale =
      job.status === 'parsing' &&
      (job.parseStartedAt === undefined ||
        nowMs - millis(job.parseStartedAt) > IMPORT_PARSE_STALE_MS);
    if (job.status !== 'uploaded' && !stale) return { state: stateOf(jobId, job) };

    if (job.status === 'uploaded') {
      if (intent === null) throw new AppError('INTERNAL', 'intent_missing');
      if (!uploaded) {
        // Not uploaded yet: refused while it still can be; once the intent expires, it never will.
        if (millis(intent.expiresAt) > nowMs) throw new AppError('INVALID_INPUT', 'no_upload');
        tx.update(jobRef(context, jobId), {
          status: 'failed',
          errorCode: 'UPLOAD_EXPIRED',
          updatedAt: now,
        });
        release(tx, context, lock, jobId);
        const state: ImportJobState = { jobId, status: 'failed', errorCode: 'UPLOAD_EXPIRED' };
        return { state };
      }
      tx.update(intentRef(context, jobId), { used: true, usedAt: now });
    }
    tx.update(jobRef(context, jobId), {
      status: 'parsing',
      parseStartedAt: now,
      ...touch(tx, context, jobId, nowMs),
    });
    return { job: { ...job, status: 'parsing' as const }, parseStartedAtMs: nowMs, caps };
  });
  if ('state' in begun) return begun.state;

  const outcome = await parseFile(context, jobId, begun.job, begun.caps, deps);
  const finished = await db().runTransaction(async (tx) => {
    const job = await readJob(tx, context, jobId);
    const lock = await readLock(tx, context);
    // Cancelled meanwhile, or a later run took over: that one decides.
    if (
      job.status !== 'parsing' ||
      job.parseStartedAt === undefined ||
      millis(job.parseStartedAt) !== begun.parseStartedAtMs
    ) {
      return stateOf(jobId, job);
    }
    const nowMs = deps.clock.now().getTime();
    const now = Timestamp.fromMillis(nowMs);
    if (!outcome.ok) {
      tx.update(jobRef(context, jobId), {
        status: 'failed',
        errorCode: outcome.code,
        updatedAt: now,
      });
      release(tx, context, lock, jobId);
      return { jobId, status: 'failed', errorCode: outcome.code } satisfies ImportJobState;
    }
    for (const [index, preview] of previewDocs(outcome.overview).entries()) {
      tx.set(previewRef(context, jobId, index), preview);
    }
    tx.update(jobRef(context, jobId), {
      status: 'needs_mapping',
      'file.format': outcome.overview.format,
      sheets: sheetSummaries(outcome.overview),
      parsedAt: now,
      ...touch(tx, context, jobId, nowMs),
    });
    return { jobId, status: 'needs_mapping' } satisfies ImportJobState;
  });

  if (!outcome.ok) {
    logger.info('import file refused', {
      companyId: context.companyId,
      jobId,
      reason: outcome.reason,
    });
    if (finished.status === 'failed') await removeFiles(context, jobId, deps, 'refused');
  }
  return finished;
}

// cancelImport ---------------------------------------------------------------------------------

type CancelInput = z.output<typeof cancelImportInputSchema>;

/** Deletes a job's files after its transaction. A failure leaves files for the lifecycle rule. */
export async function removeFiles(
  context: CompanyContext,
  jobId: string,
  deps: ImportJobDeps,
  what: 'refused' | 'cancelled',
) {
  try {
    await deps.files.remove([
      importSourcePath(context.companyId, jobId),
      importProblemsPath(context.companyId, jobId),
    ]);
  } catch (error) {
    logger.warn('import files not deleted', {
      companyId: context.companyId,
      jobId,
      what,
      errorName: error instanceof Error ? error.name : typeof error,
    });
  }
}

/**
 * Cancels a job (§7 Cancel): any open job, a paused commit, or a running one (owner, D-153). A
 * running commit stops before its next row document (each document's transaction reads the job);
 * what is already written stays, and the state returned says how far it got (`progress`). The
 * intent is used up, the lock freed if the job holds it, `import.cancelled` audited (with the
 * counts when a commit had begun), and the files deleted. Cancelling a cancelled job again returns
 * its state; an ended job is IMPORT_NOT_READY.
 */
export async function cancelImport(
  context: CompanyContext,
  input: CancelInput,
  deps: ImportJobDeps = defaultImportJobDeps,
): Promise<ImportJobState> {
  const { jobId } = input;
  const state = await db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'write', deps.clock);
    const job = await readJob(tx, context, jobId);
    const intent = await readIntent(tx, context, jobId);
    const lock = await readLock(tx, context);
    if (job.status === 'cancelled') return stateOf(jobId, job);
    if (!isImportOpen(job.status) && job.status !== 'paused' && job.status !== 'committing') {
      throw new AppError('IMPORT_NOT_READY', `status_${job.status}`);
    }
    const now = Timestamp.fromDate(deps.clock.now());
    tx.update(jobRef(context, jobId), {
      status: 'cancelled',
      cancelledBy: context.uid,
      cancelledAt: now,
      updatedAt: now,
    });
    if (intent !== null && !intent.used) {
      tx.update(intentRef(context, jobId), { used: true, usedAt: now });
    }
    release(tx, context, lock, jobId);
    deps.writeAudit(tx, context, {
      action: 'import.cancelled',
      targetType: 'import',
      targetId: jobId,
      summary: 'Cancelled an import',
      metadata: {
        jobId,
        fileKind: job.file.kind,
        ...(job.progress === undefined
          ? {}
          : {
              applied: job.progress.applied,
              conflicts: job.progress.conflicts,
              failed: job.progress.failed,
            }),
      },
      requestId: input.requestId,
    });
    return {
      jobId,
      status: 'cancelled',
      ...(job.progress === undefined ? {} : { progress: job.progress }),
    } satisfies ImportJobState;
  });
  await removeFiles(context, jobId, deps, 'cancelled');
  return state;
}
