import {
  applyAdjustment,
  categoryDocSchema,
  companyDocSchema,
  IMPORT_CHUNK_DOCS,
  ITEM_COST_HISTORY_MAX,
  IMPORT_COMMIT_STALL_MS,
  IMPORT_PREVIEW_TTL_MS,
  IMPORT_REFERENCES_PER_TRANSACTION,
  IMPORT_REPORT_MAX_BYTES,
  importChunkTaskSchema,
  IMPORT_RESULT_LIST_MAX,
  cellText,
  type ImportJobResult,
  importCommitDocIds,
  importProblemsPath,
  importRowsDocSchema,
  importSourcePath,
  isLowStock,
  itemDocSchema,
  locationDocSchema,
  nameKey,
  nameWords,
  REFERENCE_KINDS,
  supplierDocSchema,
  usageOf,
  boundedProblemReport,
  type commitImportInputSchema,
  type ImportCell,
  type ImportChunkTask,
  type ImportJobDoc,
  type ImportJobState,
  type ImportPreviewRow,
  type ImportRowResult,
  type ImportRowsDoc,
  type ItemDoc,
  type Precision,
  type ReferenceKind,
  type resumeImportInputSchema,
  type RowProblem,
} from '@pilotbin/shared';
import { createHash } from 'node:crypto';
import * as logger from 'firebase-functions/logger';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import {
  contextForImportCommitter,
  reverifyAccessInTransaction,
  type CompanyContext,
} from '../../../core/company-context';
import { deriveImportDocId } from '../../../core/derived-id';
import { AppError } from '../../../core/errors';
import { assertWithinLimit, readPlanLimitsInTransaction } from '../../../core/plan-limits';
import { consumeCounter, readCounter, readRateLimitsInTransaction } from '../../../core/rate-limit';
import { companyCollection } from '../../../core/repo';
import { guardId, reserveUnique } from '../../../core/uniqueness';
import { readUsageInTransaction, writeUsage } from '../../../core/usage';
import { countReferenceEntries, referenceEntryRef } from '../../catalog/repo/reference-repo';
import { createEvent } from '../../items/repo/event-repo';
import { companyRef, itemRef } from '../../items/repo/item-repo';
import { createMovement } from '../../items/repo/movement-repo';
import {
  costChange,
  readCostState,
  writeCost,
  type CostState,
} from '../../items/service/item-costs';
import { importReadCaps, readImportSheet } from '../reader';
import { cloudImportTasks, type ImportTasks } from '../repo/import-tasks';
import {
  defaultImportJobDeps,
  jobRef,
  millis,
  readJob,
  readLock,
  release,
  type ImportJobDeps,
} from './import-jobs';

/**
 * The commit (D-133 §7–§9; slice 5, D-153). `commitImport` takes a previewed job to `committing`
 * and enqueues the first task; `importChunk` tasks then write it, each one row document (≤ 50
 * rows) per Firestore transaction, at most four per task, one task after another:
 *
 * - **New references first,** in their own transactions (100 names each), so a row document's
 *   transaction never has to create them (it would pass Firestore's 500 writes).
 * - **Each row document,** all or nothing: the access re-check (a refusal pauses the job), the
 *   job still committing in this chain, the document not yet `committed`, then every row: a new
 *   item (its ID from the job and row, never from who commits), or an update checked against the
 *   preview's `baseVersion` and, with `set`, `baseQuantity` (Changed meanwhile, never overwritten).
 *   Blank cells are absent from the write, so they keep what's there. Quantities follow the job's
 *   mode exactly (no default). Each quantity change is one `imp_{jobId}_{rowNo}` movement with
 *   usage zeros (D-101). Costs go through the manager-only cost path; a full history leaves the
 *   cost as it was and says so. One `item.imported` per item; no `item.low_stock` events.
 * - **The last task** ends the job (`completed` or `completed_with_errors`), frees the lock,
 *   writes `import.completed` (audit) and the one `import.completed` event, then the final
 *   problem report with the commit's own outcomes.
 *
 * A retried or repeated task writes nothing twice: committed documents are skipped, IDs are
 * derived, and the event and the end are written once. A cancelled job, a paused one, or a task
 * of an older chain (a resume starts a new `commitRound`) stops before writing.
 */
export interface CommitDeps extends ImportJobDeps {
  tasks: ImportTasks;
  readSheet: typeof readImportSheet;
  /** Row documents per task (4, §7); tests lower it to stop a chain between documents. */
  chunkDocs?: number;
}

export const defaultCommitDeps: CommitDeps = {
  ...defaultImportJobDeps,
  tasks: cloudImportTasks,
  readSheet: readImportSheet,
};

type StepInput = z.output<typeof commitImportInputSchema>;
type ResumeInput = z.output<typeof resumeImportInputSchema>;
type PauseReason = 'read_only' | 'committer' | 'retries';

const stateOf = (jobId: string, job: ImportJobDoc): ImportJobState => ({
  jobId,
  status: job.status,
  ...(job.errorCode === undefined ? {} : { errorCode: job.errorCode }),
  ...(job.progress === undefined ? {} : { progress: job.progress }),
});

const nameOf = (context: CompanyContext) => (context.displayName ?? '').slice(0, 80);

// commitImport and resumeImport ----------------------------------------------------------------

/**
 * Starts the commit (§7): the job must be `preview_ready` with a preview under 24 hours old, at
 * least one New or Updated row, and room in the plan for its new items now. Counted against
 * commitImportPerHourPerUser (failing closed without it). A second call while committing, paused
 * or after the end returns the job's state and counts nothing.
 */
export async function commitImport(
  context: CompanyContext,
  input: StepInput,
  deps: CommitDeps = defaultCommitDeps,
): Promise<ImportJobState> {
  const { jobId } = input;
  const outcome = await db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'write', deps.clock);
    const job = await readJob(tx, context, jobId);
    if (job.committedAt !== undefined) return { state: stateOf(jobId, job), started: false };
    const lock = await readLock(tx, context);
    const limits = await readPlanLimitsInTransaction(tx, context);
    const usage = await readUsageInTransaction(tx, context);
    const max = (await readRateLimitsInTransaction(tx)).commitImportPerHourPerUser;
    const nowMs = deps.clock.now().getTime();
    const counter = await readCounter(tx, 'commitImportPerHourPerUser', context.uid, nowMs);
    // Fail closed until the project's config has the limit (seeded with slice 3, D-143).
    if (max === undefined) throw new AppError('INTERNAL', 'rate_limit_unconfigured');
    const { summary, config } = job;
    if (job.status !== 'preview_ready' || summary === undefined || config === undefined) {
      throw new AppError('IMPORT_NOT_READY', `status_${job.status}`);
    }
    if (lock?.jobId !== jobId) throw new AppError('IMPORT_NOT_READY', 'lock');
    if (job.previewAt === undefined || millis(job.previewAt) + IMPORT_PREVIEW_TTL_MS <= nowMs) {
      throw new AppError('IMPORT_EXPIRED');
    }
    if (summary.new + summary.updated === 0) {
      throw new AppError('IMPORT_NOT_READY', 'nothing_to_import');
    }
    // The plan as it is now, not as the preview saw it (§17 Q8).
    if (summary.new > 0) assertWithinLimit(limits, 'maxItems', usage.itemCount, summary.new);

    consumeCounter(tx, counter, max);
    const now = Timestamp.fromMillis(nowMs);
    const progress = {
      nextDoc: 0,
      docsTotal: summary.docs.new + summary.docs.updated,
      references: 0,
      applied: 0,
      skipped: 0,
      conflicts: 0,
      failed: 0,
    };
    tx.update(jobRef(context, jobId), {
      status: 'committing',
      committedBy: context.uid,
      committedByName: nameOf(context),
      commitRequestId: input.requestId,
      commitRound: 0,
      committedAt: now,
      progressAt: now,
      updatedAt: now,
      progress,
    });
    deps.writeAudit(tx, context, {
      action: 'import.started',
      summary: 'Started an import',
      targetType: 'import',
      targetId: jobId,
      metadata: {
        jobId,
        fileKind: job.file.kind,
        rows: summary.rowsRead,
        create: summary.new,
        update: summary.updated,
        quantityMode: config.quantityMode,
      },
      requestId: input.requestId,
    });
    return {
      state: { jobId, status: 'committing', progress } satisfies ImportJobState,
      started: true,
    };
  });
  if (outcome.started) await enqueueOrPause(context.companyId, jobId, 0, deps);
  return outcome.state;
}

/**
 * Resumes a paused commit (§7), or one with no progress for 15 minutes (a lost task). Any manager;
 * the caller becomes the committer for the rest. A new chain (`commitRound` + 1) starts from the
 * last finished document; a task of the old chain stops. Rows not yet applied still check their
 * base version and quantity, so anything edited meanwhile becomes Changed meanwhile.
 */
export async function resumeImport(
  context: CompanyContext,
  input: ResumeInput,
  deps: CommitDeps = defaultCommitDeps,
): Promise<ImportJobState> {
  const { jobId } = input;
  const outcome = await db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'write', deps.clock);
    const job = await readJob(tx, context, jobId);
    const max = (await readRateLimitsInTransaction(tx)).commitImportPerHourPerUser;
    const nowMs = deps.clock.now().getTime();
    const counter = await readCounter(tx, 'commitImportPerHourPerUser', context.uid, nowMs);
    if (max === undefined) throw new AppError('INTERNAL', 'rate_limit_unconfigured');
    const stalled =
      job.status === 'committing' &&
      (job.progressAt === undefined || millis(job.progressAt) + IMPORT_COMMIT_STALL_MS <= nowMs);
    if ((job.status !== 'paused' && !stalled) || job.progress === undefined) {
      throw new AppError('IMPORT_NOT_READY', `status_${job.status}`);
    }

    consumeCounter(tx, counter, max);
    const round = (job.commitRound ?? 0) + 1;
    const now = Timestamp.fromMillis(nowMs);
    // A resume clears why it paused.
    const progress = Object.fromEntries(
      Object.entries(job.progress).filter(([key]) => key !== 'pausedReason'),
    ) as Omit<typeof job.progress, 'pausedReason'>;
    tx.update(jobRef(context, jobId), {
      status: 'committing',
      committedBy: context.uid,
      committedByName: nameOf(context),
      commitRound: round,
      resumedBy: context.uid,
      resumedAt: now,
      progressAt: now,
      updatedAt: now,
      progress,
    });
    // Audited (D-159 §9): the resumer becomes who the rest of the commit runs as.
    deps.writeAudit(tx, context, {
      action: 'import.resumed',
      summary: 'Resumed an import',
      targetType: 'import',
      targetId: jobId,
      metadata: {
        jobId,
        reason: job.status === 'paused' ? (job.progress.pausedReason ?? 'retries') : 'stalled',
        applied: progress.applied,
        conflicts: progress.conflicts,
        failed: progress.failed,
      },
      requestId: input.requestId,
    });
    return {
      state: { jobId, status: 'committing', progress } satisfies ImportJobState,
      round,
    };
  });
  await enqueueOrPause(context.companyId, jobId, outcome.round, deps);
  return outcome.state;
}

/** The chain's first task; if it can't be enqueued, the job pauses so Resume is offered at once. */
async function enqueueOrPause(companyId: string, jobId: string, round: number, deps: CommitDeps) {
  try {
    await deps.tasks.enqueue({ companyId, jobId, n: 0, round });
  } catch (error) {
    logger.error('import task not enqueued', {
      companyId,
      jobId,
      errorName: error instanceof Error ? error.name : typeof error,
    });
    await pauseImportCommit({ companyId, jobId, n: 0, round }, 'retries', deps);
  }
}

// The chunk task --------------------------------------------------------------------------------

/** A refusal of the access re-check: the commit pauses instead of retrying (§7). */
function pauseReasonOf(error: unknown): PauseReason | null {
  if (!(error instanceof AppError)) return null;
  if (error.code === 'PERMISSION_DENIED') return 'committer';
  if (error.code === 'ENTITLEMENT_READ_ONLY' || error.code === 'ENTITLEMENT_BLOCKED') {
    return 'read_only';
  }
  return null;
}

/**
 * One task of the chain (§7). Stops (writes nothing) when the job is no longer committing in this
 * chain. Otherwise: the new references, then up to four row documents, then the next task, or
 * the end. Anything else thrown is retried by Cloud Tasks; the handler pauses the job on the last
 * attempt.
 */
export async function runImportChunk(
  task: ImportChunkTask,
  deps: CommitDeps = defaultCommitDeps,
): Promise<void> {
  const parsed = importChunkTaskSchema.safeParse(task);
  if (!parsed.success) {
    logger.error('import task refused: bad payload');
    return;
  }
  const { companyId, jobId, n, round } = parsed.data;
  const context = await contextForImportCommitter(companyId, jobId);
  if (context === null) return;
  try {
    if ((await createReferences(context, jobId, round, deps)) === 'stop') return;
    const limit = deps.chunkDocs ?? IMPORT_CHUNK_DOCS;
    for (let i = 0; i < limit; i += 1) {
      const step = await commitRowDoc(context, jobId, round, deps);
      if (step === 'stop') return;
      if (step === 'done') {
        await finishCommit(context, jobId, round, deps);
        return;
      }
    }
    // More to do: the next task. Its ID is fixed, so a retried enqueue makes no second task.
    await deps.tasks.enqueue({ companyId, jobId, n: n + 1, round });
  } catch (error) {
    const reason = pauseReasonOf(error);
    if (reason === null) throw error;
    await pauseJob(context, jobId, round, reason, deps);
  }
}

/** Pauses the chain's job (the handler's last retry, or a refusal): what is written stays. */
export async function pauseImportCommit(
  task: ImportChunkTask,
  reason: PauseReason,
  deps: CommitDeps = defaultCommitDeps,
): Promise<void> {
  const context = await contextForImportCommitter(task.companyId, task.jobId);
  if (context === null) return;
  await pauseJob(context, task.jobId, task.round, reason, deps);
}

async function pauseJob(
  context: CompanyContext,
  jobId: string,
  round: number,
  reason: PauseReason,
  deps: CommitDeps,
) {
  await db().runTransaction(async (tx) => {
    const active = activeJob(await readJob(tx, context, jobId), round);
    if (active === null) return;
    const { progress } = active;
    const now = Timestamp.fromDate(deps.clock.now());
    // The lock stays: a paused commit holds it until it ends (§11).
    tx.update(jobRef(context, jobId), {
      status: 'paused',
      pausedAt: now,
      updatedAt: now,
      progress: { ...progress, pausedReason: reason },
    });
    deps.writeAudit(tx, context, {
      action: 'import.paused',
      summary: 'An import paused',
      targetType: 'import',
      targetId: jobId,
      metadata: {
        jobId,
        reason,
        applied: progress.applied,
        conflicts: progress.conflicts,
        failed: progress.failed,
      },
      requestId: active.commitRequestId,
    });
  });
}

/** The job as this chain sees it, or null when the chain must stop. */
function activeJob(job: ImportJobDoc, round: number) {
  if (job.status !== 'committing' || (job.commitRound ?? 0) !== round) return null;
  const { progress, summary, config, commitRequestId } = job;
  if (progress === undefined || summary === undefined || config === undefined) return null;
  if (commitRequestId === undefined) return null;
  return { progress, summary, config, commitRequestId };
}

// New references ---------------------------------------------------------------------------------

const REFERENCE_SCHEMAS = {
  category: categoryDocSchema,
  supplier: supplierDocSchema,
  location: locationDocSchema,
} as const;

const referenceIdOf = (context: CompanyContext, jobId: string, kind: ReferenceKind, name: string) =>
  deriveImportDocId(context.companyId, jobId, `ref_${kind}`, nameKey(name));

/**
 * The preview's new names (§17 Q5), created before any row, 100 per transaction (3 writes each:
 * the entry, its name guard, `{kind}.created`). A name someone took meanwhile is left alone: rows
 * use that entry. A kind at its 500 entries makes no more: rows naming those fail (Not imported).
 */
async function createReferences(
  context: CompanyContext,
  jobId: string,
  round: number,
  deps: CommitDeps,
): Promise<'go' | 'stop'> {
  for (;;) {
    const step = await db().runTransaction(async (tx): Promise<'go' | 'stop' | 'more'> => {
      await reverifyAccessInTransaction(tx, context, 'write', deps.clock);
      const job = activeJob(await readJob(tx, context, jobId), round);
      if (job === null) return 'stop';
      const names = REFERENCE_KINDS.flatMap((kind) =>
        job.summary.newReferences[kind].map((name) => ({ kind, name })),
      );
      const done = job.progress.references ?? 0;
      if (done >= names.length) return 'go';
      const batch = names.slice(done, done + IMPORT_REFERENCES_PER_TRANSACTION);

      // Reads first: each entry, the kind's count, each name's guard (through reserveUnique).
      const counts = new Map<ReferenceKind, number>();
      for (const kind of new Set(batch.map((b) => b.kind))) {
        counts.set(kind, await countReferenceEntries(tx, context, kind));
      }
      const creates: Array<{ kind: ReferenceKind; id: string; name: string; commit: () => void }> =
        [];
      for (const { kind, name } of batch) {
        const id = referenceIdOf(context, jobId, kind, name);
        if ((await tx.get(referenceEntryRef(context, kind, id))).exists) continue;
        if ((counts.get(kind) ?? 0) >= 500) continue;
        try {
          const commit = await reserveUnique(tx, context, {
            kind,
            refId: id,
            previous: null,
            next: name,
          });
          creates.push({ kind, id, name, commit });
          counts.set(kind, (counts.get(kind) ?? 0) + 1);
        } catch (error) {
          // Taken meanwhile: the rows use whichever entry holds the name now.
          if (!(error instanceof AppError) || !error.code.startsWith('NAME_TAKEN')) throw error;
        }
      }

      const now = Timestamp.fromDate(deps.clock.now());
      for (const { kind, id, name, commit } of creates) {
        commit();
        const parsed = REFERENCE_SCHEMAS[kind].safeParse({
          name,
          nameLower: nameKey(name),
          status: 'active',
          createdAt: now,
          createdBy: context.uid,
          updatedAt: now,
          version: 1,
        });
        if (!parsed.success) throw new AppError('INTERNAL', 'reference_invalid');
        tx.create(referenceEntryRef(context, kind, id), parsed.data);
        deps.writeAudit(tx, context, {
          action: `${kind}.created`,
          summary: `Added a ${kind} (import)`,
          targetType: kind,
          targetId: id,
          metadata: { name, jobId },
          requestId: job.commitRequestId,
        });
      }
      tx.update(jobRef(context, jobId), {
        'progress.references': done + batch.length,
        progressAt: now,
      });
      return done + batch.length >= names.length ? 'go' : 'more';
    });
    if (step !== 'more') return step;
  }
}

// Row documents ------------------------------------------------------------------------------------

type Write = NonNullable<ImportPreviewRow['write']>;
type RefWrite = Write['refs'][ReferenceKind];

interface Decision {
  row: ImportPreviewRow;
  result: ImportRowResult;
  apply?: () => void;
}

const failed = (problem: RowProblem): ImportRowResult => ({
  status: 'failed',
  problems: [problem],
});
const conflict = (problem: RowProblem): ImportRowResult => ({
  status: 'conflict',
  problems: [problem],
});

/** Form values to stored ones: `{ date }` becomes a Timestamp. */
function storedCustom(custom: Write['custom']): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(custom).map(([id, value]) => [
      id,
      typeof value === 'object' ? Timestamp.fromMillis(value.date) : value,
    ]),
  );
}

/**
 * One row document, in one transaction (§7): all or nothing. Returns 'done' when every document
 * is committed, 'stop' when the chain must end.
 */
async function commitRowDoc(
  context: CompanyContext,
  jobId: string,
  round: number,
  deps: CommitDeps,
): Promise<'next' | 'done' | 'stop'> {
  return db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'write', deps.clock);
    const job = activeJob(await readJob(tx, context, jobId), round);
    if (job === null) return 'stop';
    const { progress, summary, config } = job;
    if (progress.nextDoc >= progress.docsTotal) return 'done';
    const docId = importCommitDocIds(summary.docs)[progress.nextDoc];
    if (docId === undefined) throw new AppError('INTERNAL', 'commit_doc_missing');
    const rowRef = jobRef(context, jobId).collection('rows').doc(docId);
    const parsedDoc = importRowsDocSchema.safeParse((await tx.get(rowRef)).data());
    if (!parsedDoc.success) throw new AppError('INTERNAL', 'row_doc_unreadable');
    const rowDoc: ImportRowsDoc = parsedDoc.data;
    const nowMs = deps.clock.now().getTime();
    const now = Timestamp.fromMillis(nowMs);
    if (rowDoc.committed === true) {
      // Written already (by this task's earlier run): move on.
      tx.update(jobRef(context, jobId), {
        'progress.nextDoc': progress.nextDoc + 1,
        progressAt: now,
      });
      return 'next';
    }

    const company = companyDocSchema.safeParse((await tx.get(companyRef(context))).data());
    if (!company.success) throw new AppError('INTERNAL', 'company_unreadable');
    const allowNegative = company.data.settings.allowNegativeStock;
    const anyNew = rowDoc.outcome === 'new';
    const usage = anyNew ? await readUsageInTransaction(tx, context) : null;
    const limits = anyNew ? await readPlanLimitsInTransaction(tx, context) : null;
    let created = 0;

    // The references the rows name, resolved once per document (reads only).
    const refs = new Map<string, { id: string } | { problem: RowProblem }>();
    const resolve = async (kind: ReferenceKind, ref: RefWrite) => {
      if (ref === undefined) return null;
      const key = `${kind}|${'id' in ref ? `id:${ref.id}` : `name:${nameKey(ref.create)}`}`;
      const known = refs.get(key);
      if (known !== undefined) return known;
      let id: string | null = 'id' in ref ? ref.id : null;
      const name = 'create' in ref ? ref.create : undefined;
      if (id === null) {
        const guard = await tx.get(
          companyCollection(context, 'uniq').doc(guardId(kind, name ?? '')),
        );
        const holder: unknown = guard.get('refId');
        id = guard.exists && typeof holder === 'string' ? holder : null;
      }
      let found: { id: string } | { problem: RowProblem };
      if (id === null) {
        found = {
          problem: { code: 'ROW_REF_LIMIT', kind, ...(name === undefined ? {} : { value: name }) },
        };
      } else {
        const entry = await tx.get(referenceEntryRef(context, kind, id));
        const status: unknown = entry.get('status');
        found =
          entry.exists && status === 'active'
            ? { id }
            : {
                problem: {
                  code: 'ROW_REF_ARCHIVED',
                  kind,
                  ...(name === undefined ? {} : { value: name }),
                },
              };
      }
      refs.set(key, found);
      return found;
    };

    // Quantities are exactly what the preview writes (classify.ts); anything else is a server
    // fault. A new item's write is its starting stock, `set` in every mode (0 when the job
    // ignores quantities, §5.1); an update's follows the job's mode, and has none under `ignore`.
    const quantityOf = (write: Write) => {
      const q = write.quantity;
      if (q === undefined) return undefined;
      const expected =
        rowDoc.outcome === 'new'
          ? q.mode === 'set' && (config.quantityMode !== 'ignore' || q.to === 0)
          : q.mode === config.quantityMode;
      if (!expected) throw new AppError('INTERNAL', 'quantity_mode_mismatch');
      return q;
    };

    // Reads and decisions, row by row; the writes are queued for after every read.
    const decisions: Decision[] = [];
    for (const row of rowDoc.rows) {
      const write = row.write;
      if (write === undefined) throw new AppError('INTERNAL', 'row_without_write');
      const quantity = quantityOf(write);
      const refIds: Partial<Record<ReferenceKind, string>> = {};
      let refProblem: RowProblem | null = null;
      for (const kind of REFERENCE_KINDS) {
        const found = await resolve(kind, write.refs[kind]);
        if (found === null) continue;
        if ('problem' in found) refProblem ??= found.problem;
        else refIds[kind] = found.id;
      }
      const costState =
        write.unitCostMinor === undefined ? null : (id: string) => readCostState(tx, context, id);

      const rowCtx: RowContext = {
        tx,
        context,
        jobId,
        allowNegative,
        costState,
        now,
        commitRequestId: job.commitRequestId,
        deps,
      };
      if (rowDoc.outcome === 'new') {
        decisions.push(
          await decideNew(
            {
              ...rowCtx,
              room: () => {
                if (usage === null || limits === null) return false;
                try {
                  assertWithinLimit(limits, 'maxItems', usage.itemCount + created);
                  return true;
                } catch {
                  return false;
                }
              },
              onCreate: () => {
                created += 1;
              },
            },
            row,
            write,
            quantity,
            refIds,
            refProblem,
          ),
        );
      } else {
        decisions.push(await decideUpdate(rowCtx, row, write, quantity, refIds, refProblem));
      }
    }

    // Writes.
    const counts = { applied: 0, conflicts: 0, failed: 0 };
    for (const decision of decisions) {
      decision.apply?.();
      if (decision.result.status === 'applied') counts.applied += 1;
      else if (decision.result.status === 'conflict') counts.conflicts += 1;
      else counts.failed += 1;
    }
    tx.update(rowRef, {
      committed: true,
      rows: decisions.map(({ row, result }) => ({ ...row, result })),
    });
    if (usage !== null && created > 0) {
      writeUsage(tx, context, { ...usage, itemCount: usage.itemCount + created });
    }
    tx.update(jobRef(context, jobId), {
      progress: {
        ...progress,
        nextDoc: progress.nextDoc + 1,
        applied: progress.applied + counts.applied,
        conflicts: progress.conflicts + counts.conflicts,
        failed: progress.failed + counts.failed,
      },
      progressAt: now,
      updatedAt: now,
    });
    return 'next';
  });
}

interface RowContext {
  tx: Transaction;
  context: CompanyContext;
  jobId: string;
  allowNegative: boolean;
  costState: ((itemId: string) => Promise<CostState>) | null;
  now: Timestamp;
  commitRequestId: string;
  deps: CommitDeps;
}

/** The left-low-or-out note for `import.completed` (§8). */
function leftOf(item: { name: string; quantity: number; minQuantity: number | null }) {
  const low = item.quantity <= 0 || isLowStock(item.quantity, item.minQuantity);
  return low
    ? { left: { itemName: item.name, quantity: item.quantity, minQuantity: item.minQuantity } }
    : {};
}

/**
 * The cost part of a row (D-136): the write through the manager-only cost path (the committer is
 * a manager, re-checked in this transaction), or, with a full history, the note that the cost stays
 * as it was while the row's other changes still apply (owner, D-153).
 */
async function costDecision(
  write: Write,
  itemId: string,
  ctx: RowContext,
): Promise<{ apply: ((itemName: string) => void) | null; note: RowProblem | null }> {
  if (write.unitCostMinor === undefined || ctx.costState === null) {
    return { apply: null, note: null };
  }
  const next = write.unitCostMinor;
  const state = await ctx.costState(itemId);
  const change = costChange(state, next);
  if (change === null) return { apply: null, note: null };
  if (state.entries >= ITEM_COST_HISTORY_MAX) {
    return { apply: null, note: { code: 'ROW_COST_HISTORY_FULL' } };
  }
  return {
    note: null,
    apply: (itemName) => {
      writeCost(
        ctx.tx,
        ctx.context,
        {
          itemId,
          itemName,
          state,
          next,
          change,
          now: ctx.now,
          requestId: ctx.commitRequestId,
          jobId: ctx.jobId,
        },
        ctx.deps,
      );
    },
  };
}

function movementOf(
  ctx: RowContext,
  row: ImportPreviewRow,
  itemId: string,
  item: { name: string; unit: string },
  from: number,
  to: number,
  mode: 'set' | 'add' | undefined,
) {
  createMovement(ctx.tx, ctx.context, `imp_${ctx.jobId}_${String(row.rowNo)}`, {
    itemId,
    itemName: item.name,
    unit: item.unit,
    previousQuantity: from,
    newQuantity: to,
    delta: to - from,
    source: { type: 'import', refId: ctx.jobId },
    mode: mode === 'add' ? 'delta' : 'set',
    performedBy: ctx.context.uid,
    performedByName: nameOf(ctx.context),
    requestId: ctx.commitRequestId,
    // An import counts in neither Used nor Received (D-101).
    usage: usageOf({ delta: to - from, source: { type: 'import' } }, ctx.now),
    createdAt: ctx.now,
  });
}

/** A New row: the item as createItem makes it, with its import movement instead of `init_`. */
async function decideNew(
  ctx: RowContext & { room: () => boolean; onCreate: () => void },
  row: ImportPreviewRow,
  write: Write,
  quantity: Write['quantity'],
  refIds: Partial<Record<ReferenceKind, string>>,
  refProblem: RowProblem | null,
): Promise<Decision> {
  const { tx, context } = ctx;
  if (refProblem !== null) return { row, result: failed(refProblem) };
  // Never from who commits: a resume by another manager makes the same item (§7).
  const id = deriveImportDocId(context.companyId, ctx.jobId, 'item', String(row.rowNo));
  const name = write.name ?? '';
  const start = quantity === undefined ? 0 : quantity.mode === 'set' ? quantity.to : quantity.add;
  if (start < 0 && !ctx.allowNegative) {
    return { row, result: failed({ code: 'ROW_NEGATIVE', reason: 'starting' }) };
  }
  let commitSku: () => void = () => undefined;
  if (write.sku !== undefined) {
    try {
      commitSku = await reserveUnique(tx, context, {
        kind: 'sku',
        refId: id,
        previous: null,
        next: write.sku,
      });
    } catch (error) {
      if (!(error instanceof AppError) || !error.code.startsWith('SKU_TAKEN')) throw error;
      return { row, result: failed({ code: 'ROW_SKU_TAKEN', column: 'SKU', value: write.sku }) };
    }
  }
  if (!ctx.room()) return { row, result: failed({ code: 'ROW_PLAN_LIMIT' }) };
  ctx.onCreate();
  const cost = await costDecision(write, id, ctx);
  const minQuantity = write.minQuantity ?? null;
  const parsed = itemDocSchema.safeParse({
    name,
    nameLower: nameKey(name),
    nameWords: nameWords(name),
    ...(write.sku === undefined ? {} : { sku: write.sku, skuLower: nameKey(write.sku) }),
    ...(write.description === undefined ? {} : { description: write.description }),
    ...(write.orderLink === undefined ? {} : { orderLink: write.orderLink }),
    categoryId: refIds.category ?? null,
    supplierId: refIds.supplier ?? null,
    locationId: refIds.location ?? null,
    custom: storedCustom(write.custom),
    unit: write.unit,
    precision: write.precision ?? 0,
    quantity: start,
    minQuantity,
    lowStock: isLowStock(start, minQuantity),
    status: 'active',
    procurement: { state: 'none' },
    lastMovementAt: ctx.now,
    usageFrom: ctx.now,
    createdAt: ctx.now,
    createdBy: context.uid,
    createdByName: nameOf(context),
    updatedAt: ctx.now,
    updatedBy: context.uid,
    version: 1,
  });
  if (!parsed.success) throw new AppError('INTERNAL', 'import_item_invalid');
  const item: ItemDoc = parsed.data;
  return {
    row: { ...row, itemId: id },
    result: {
      status: 'applied',
      ...(cost.note === null ? {} : { problems: [cost.note] }),
      ...leftOf(item),
    },
    apply: () => {
      commitSku();
      tx.create(itemRef(context, id), item);
      movementOf(ctx, row, id, item, 0, start, quantity?.mode);
      cost.apply?.(item.name);
      ctx.deps.writeAudit(
        tx,
        context,
        {
          action: 'item.imported',
          summary: 'Added an item (import)',
          targetType: 'item',
          targetId: id,
          metadata: { name: item.name, jobId: ctx.jobId, created: true },
          requestId: ctx.commitRequestId,
        },
        { at: ctx.now },
      );
    },
  };
}

/**
 * An Updated row (§7): Changed meanwhile when the item moved on since the preview (its version,
 * archived, or with `set` its quantity), never overwritten. Otherwise only the fields in the
 * write change (blank cells are absent from it); details bump `version`, a quantity doesn't (a
 * stock write, D-075). `procurement`, the confirm-request fields and the photo are never touched.
 */
async function decideUpdate(
  ctx: RowContext,
  row: ImportPreviewRow,
  write: Write,
  quantity: Write['quantity'],
  refIds: Partial<Record<ReferenceKind, string>>,
  refProblem: RowProblem | null,
): Promise<Decision> {
  const { tx, context } = ctx;
  const id = row.itemId;
  if (id === undefined || row.baseVersion === undefined) {
    throw new AppError('INTERNAL', 'update_without_item');
  }
  const snapshot = await tx.get(itemRef(context, id));
  if (!snapshot.exists) return { row, result: conflict({ code: 'ROW_CHANGED' }) };
  const parsedItem = itemDocSchema.safeParse(snapshot.data());
  if (!parsedItem.success) throw new AppError('INTERNAL', 'item_unreadable');
  const item = parsedItem.data;
  if (item.status !== 'active') return { row, result: conflict({ code: 'ROW_ITEM_ARCHIVED' }) };
  if (item.version !== row.baseVersion) return { row, result: conflict({ code: 'ROW_CHANGED' }) };
  if (quantity?.mode === 'set' && item.quantity !== row.baseQuantity) {
    return { row, result: conflict({ code: 'ROW_STOCK_CHANGED' }) };
  }
  if (refProblem !== null) return { row, result: failed(refProblem) };

  // The new stock, by the stock rules (precision, negative stock), when the row changes it.
  let nextQuantity: number | null = null;
  if (quantity !== undefined) {
    const outcome = applyAdjustment(
      item.quantity,
      quantity.mode === 'set'
        ? { mode: 'set', quantity: quantity.to }
        : { mode: 'delta', delta: quantity.add },
      item.precision as Precision,
      ctx.allowNegative,
    );
    if (!outcome.ok) {
      return {
        row,
        result: failed(
          outcome.reason === 'negative'
            ? { code: 'ROW_NEGATIVE', reason: 'stock' }
            : { code: 'ROW_TOO_PRECISE', limit: item.precision },
        ),
      };
    }
    if (outcome.newQuantity !== item.quantity) nextQuantity = outcome.newQuantity;
  }

  // Details: only what the write holds.
  const details: Record<string, unknown> = {};
  const fields: string[] = [];
  const set = (field: string, value: unknown, stored: Record<string, unknown> = {}) => {
    fields.push(field);
    Object.assign(details, { [field]: value }, stored);
  };
  if (write.name !== undefined && write.name !== item.name) {
    set('name', write.name, { nameLower: nameKey(write.name), nameWords: nameWords(write.name) });
  }
  let commitSku: () => void = () => undefined;
  if (write.sku !== undefined && write.sku !== item.sku) {
    try {
      commitSku = await reserveUnique(tx, context, {
        kind: 'sku',
        refId: id,
        previous: item.sku ?? null,
        next: write.sku,
      });
    } catch (error) {
      if (!(error instanceof AppError) || !error.code.startsWith('SKU_TAKEN')) throw error;
      return { row, result: failed({ code: 'ROW_SKU_TAKEN', column: 'SKU', value: write.sku }) };
    }
    set('sku', write.sku, { skuLower: nameKey(write.sku) });
  }
  if (write.description !== undefined && write.description !== item.description) {
    set('description', write.description);
  }
  if (write.orderLink !== undefined && write.orderLink !== item.orderLink) {
    set('orderLink', write.orderLink);
  }
  if (write.minQuantity !== undefined && write.minQuantity !== item.minQuantity) {
    set('minQuantity', write.minQuantity);
  }
  for (const kind of REFERENCE_KINDS) {
    const refId = refIds[kind];
    const field = REFERENCE_FIELDS_OF[kind];
    if (refId !== undefined && refId !== item[field]) set(field, refId);
  }
  if (Object.keys(write.custom).length > 0) {
    // Merged: values in other columns, and fields the file doesn't have, stay as they are.
    set('custom', { ...item.custom, ...storedCustom(write.custom) });
  }
  const cost = await costDecision(write, id, ctx);
  if (cost.apply !== null) fields.push('unitCost');

  const quantityAfter = nextQuantity ?? item.quantity;
  const minAfter = (details['minQuantity'] as number | undefined) ?? item.minQuantity;
  const changes: Record<string, unknown> = { ...details };
  if (fields.length > 0) changes['version'] = item.version + 1;
  if (nextQuantity !== null) {
    changes['quantity'] = nextQuantity;
    changes['lastMovementAt'] = ctx.now;
    if (item.usageFrom === undefined) changes['usageFrom'] = ctx.now;
  }
  if (nextQuantity !== null || 'minQuantity' in details) {
    changes['lowStock'] = isLowStock(quantityAfter, minAfter);
  }
  const changed = Object.keys(changes).length > 0 || cost.apply !== null;
  if (changed) {
    changes['updatedAt'] = ctx.now;
    changes['updatedBy'] = context.uid;
  }
  const after = itemDocSchema.safeParse({ ...item, ...changes });
  if (!after.success) throw new AppError('INTERNAL', 'import_update_invalid');
  const name = after.data.name;
  return {
    row,
    result: {
      status: 'applied',
      ...(cost.note === null ? {} : { problems: [cost.note] }),
      ...leftOf(after.data),
    },
    apply: () => {
      if (!changed) return;
      commitSku();
      tx.update(itemRef(context, id), changes);
      if (nextQuantity !== null)
        movementOf(ctx, row, id, item, item.quantity, nextQuantity, quantity?.mode);
      cost.apply?.(name);
      ctx.deps.writeAudit(
        tx,
        context,
        {
          action: 'item.imported',
          summary: 'Updated an item (import)',
          targetType: 'item',
          targetId: id,
          // The names of the changed fields, never their values (§9).
          metadata: {
            name,
            jobId: ctx.jobId,
            ...(fields.length === 0 ? {} : { fields: fields.join(',') }),
            ...(nextQuantity === null
              ? {}
              : { quantity: quantity?.mode === 'add' ? 'added' : 'set' }),
          },
          requestId: ctx.commitRequestId,
        },
        { at: ctx.now },
      );
    },
  };
}

const REFERENCE_FIELDS_OF = {
  category: 'categoryId',
  supplier: 'supplierId',
  location: 'locationId',
} as const satisfies Record<ReferenceKind, keyof ItemDoc>;

// The end -------------------------------------------------------------------------------------------

/** `import.completed`'s event ID and dedupe key (lower case, as the schema requires). */
function completedEvent(jobId: string) {
  const hex = createHash('sha256').update(`import|${jobId}`).digest('hex').slice(0, 40);
  return { id: `import_completed_${jobId}`, dedupeKey: `import_completed_${hex}` };
}

/**
 * The last task (§7–§9): the job `completed`, or `completed_with_errors` when any row was changed
 * meanwhile, not imported, or a problem at the preview; the lock freed; `import.completed` audited;
 * the one `import.completed` event, with the items left low or out. Then the final problem report.
 * Written once: a repeated end finds the job no longer committing.
 */
async function finishCommit(
  context: CompanyContext,
  jobId: string,
  round: number,
  deps: CommitDeps,
) {
  // The row documents' results (≤ 100 documents for 5,000 rows), read once, outside the end's
  // transaction: committed documents never change again.
  const first = await db().runTransaction(async (tx) =>
    activeJob(await readJob(tx, context, jobId), round),
  );
  if (first === null) return;
  const docIds = importCommitDocIds(first.summary.docs);
  const rows = jobRef(context, jobId).collection('rows');
  const docs = await Promise.all(docIds.map((id) => rows.doc(id).get()));
  let created = 0;
  let updated = 0;
  const left: Array<{
    itemId: string;
    itemName: string;
    quantity: number;
    minQuantity: number | null;
  }> = [];
  let lowCount = 0;
  let outCount = 0;
  const notApplied: ImportJobResult['notApplied'] = [];
  // A row's label on the result screen: its Name cell, else its SKU (D-159 §9).
  const labelColumn = first.config.mapping['name'] ?? first.config.mapping['sku'];
  const labelOf = (row: { cells: Array<{ column: number; value: unknown }> }) => {
    const cell = row.cells.find((c) => c.column === labelColumn);
    const text = cell === undefined ? '' : cellText(cell.value as Parameters<typeof cellText>[0]);
    return text === '' ? {} : { label: text.slice(0, 120) };
  };
  for (const snapshot of docs) {
    const parsed = importRowsDocSchema.safeParse(snapshot.data());
    if (!parsed.success) throw new AppError('INTERNAL', 'row_doc_unreadable');
    for (const row of parsed.data.rows) {
      const result = row.result;
      if (result !== undefined && result.status !== 'applied') {
        if (notApplied.length < IMPORT_RESULT_LIST_MAX) {
          const problem = result.problems?.[0];
          notApplied.push({
            rowNo: row.rowNo,
            ...labelOf(row),
            status: result.status,
            ...(problem === undefined ? {} : { problem }),
          });
        }
        continue;
      }
      if (result?.status !== 'applied') continue;
      if (parsed.data.outcome === 'new') created += 1;
      else updated += 1;
      const note = result.left;
      if (note === undefined || row.itemId === undefined) continue;
      if (note.quantity <= 0) outCount += 1;
      else lowCount += 1;
      if (left.length < IMPORT_RESULT_LIST_MAX) left.push({ itemId: row.itemId, ...note });
    }
  }

  const finished = await db().runTransaction(async (tx) => {
    const job = await readJob(tx, context, jobId);
    const active = activeJob(job, round);
    if (active === null || active.progress.nextDoc < active.progress.docsTotal) return false;
    const lock = await readLock(tx, context);
    const event = completedEvent(jobId);
    const eventRef = companyCollection(context, 'events').doc(event.id);
    const eventExists = (await tx.get(eventRef)).exists;
    const { progress, summary } = active;
    const errors = progress.conflicts + progress.failed + summary.problem > 0;
    const now = Timestamp.fromDate(deps.clock.now());
    const result: ImportJobResult = {
      created,
      updated,
      changedMeanwhile: progress.conflicts,
      notImported: progress.failed + summary.problem,
      lowCount,
      outCount,
      items: left,
      notApplied,
    };
    tx.update(jobRef(context, jobId), {
      status: errors ? 'completed_with_errors' : 'completed',
      // What the result screen shows, read with the job (D-159 §9).
      result,
      completedAt: now,
      progressAt: now,
      updatedAt: now,
    });
    release(tx, context, lock, jobId);
    deps.writeAudit(tx, context, {
      action: 'import.completed',
      summary: 'Finished an import',
      targetType: 'import',
      targetId: jobId,
      metadata: {
        jobId,
        fileKind: job.file.kind,
        created,
        updated,
        changedMeanwhile: result.changedMeanwhile,
        notImported: result.notImported,
      },
      requestId: active.commitRequestId,
    });
    // One summary event in place of per-item low-stock events (FR-IMP-11, §8).
    if (!eventExists) {
      createEvent(tx, context, event.id, {
        type: 'import.completed',
        dedupeKey: event.dedupeKey,
        payload: { jobId, created, updated, lowCount, outCount },
        ...(left.length === 0 ? {} : { items: left }),
        createdAt: now,
        processing: 'pending',
      });
    }
    return true;
  });
  if (finished) await writeFinalReport(context, jobId, first.summary.docs, deps);
}

/**
 * The final problem report (§7): the preview's problem rows and the commit's own outcomes
 * (Changed meanwhile, Not imported, a cost left unchanged), with each row's cells from the source
 * file. A report that can't be made is logged, never a failed import: what was imported stands.
 */
async function writeFinalReport(
  context: CompanyContext,
  jobId: string,
  docCounts: { new: number; updated: number; problem: number },
  deps: CommitDeps,
) {
  try {
    const job = await db().runTransaction(async (tx) => ({
      job: await readJob(tx, context, jobId),
      limits: await readPlanLimitsInTransaction(tx, context),
    }));
    const config = job.job.config;
    if (config === undefined) return;
    const rows = jobRef(context, jobId).collection('rows');
    const ids = [
      ...importCommitDocIds(docCounts),
      ...Array.from(
        { length: docCounts.problem },
        (_, i) => `problem_${String(i + 1).padStart(4, '0')}`,
      ),
    ];
    const problems = new Map<number, RowProblem[]>();
    for (const snapshot of await Promise.all(ids.map((id) => rows.doc(id).get()))) {
      const parsed = importRowsDocSchema.safeParse(snapshot.data());
      if (!parsed.success) continue;
      for (const row of parsed.data.rows) {
        const all = [...row.problems, ...(row.result?.problems ?? [])] as RowProblem[];
        if (all.length > 0) problems.set(row.rowNo, all);
      }
    }
    const path = importProblemsPath(context.companyId, jobId);
    if (problems.size === 0) return;
    const bytes = await deps.files.read(importSourcePath(context.companyId, jobId));
    if (bytes === null) return;
    const sheet = await deps.readSheet(bytes, {
      kind: job.job.file.kind,
      caps: importReadCaps(job.limits),
      sheetName: config.sheetName,
    });
    const headers: ImportCell[] = [
      ...(sheet.rows.find((row) => row.rowNo === config.headerRow)?.cells ?? []),
    ];
    const report = boundedProblemReport({
      headers,
      rows: sheet.rows
        .filter((row) => problems.has(row.rowNo))
        .map((row) => ({
          rowNo: row.rowNo,
          cells: row.cells,
          problems: problems.get(row.rowNo) ?? [],
        })),
      maxBytes: IMPORT_REPORT_MAX_BYTES,
    });
    await deps.files.save(path, report.csv, 'text/csv; charset=utf-8');
    // Its row count, for the result screen and the download's audit entry (D-159 §9).
    await db().runTransaction(async (tx) => {
      const ended = await readJob(tx, context, jobId);
      if (ended.result === undefined) return;
      tx.update(jobRef(context, jobId), { result: { ...ended.result, reportRows: report.rows } });
    });
  } catch (error) {
    logger.warn('import final report not written', {
      companyId: context.companyId,
      jobId,
      errorName: error instanceof Error ? error.name : typeof error,
    });
  }
}
