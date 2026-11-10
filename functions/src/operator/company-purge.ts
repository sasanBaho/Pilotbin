import {
  COMPANY_PURGE_EXTRA_PHASES,
  COMPANY_PURGE_PHASES,
  companyStoragePrefixes,
  type CompanyId,
  type CompanyPurgePhase,
  type DeletionReasonCode,
} from '@pilotbin/shared';

/**
 * The company purge (D-177, design §5.5): the fence's decision, pure, shared by the Admin store's
 * transaction and the unit tests' fake; and the phase loop, which resumes from the tombstone.
 */

/** A committing import that moved within this long still has a task chain running (§4.4). */
export const BUSY_IMPORT_MS = 15 * 60 * 1000;

/** The import statuses the fence looks at: everything not ended. */
export const UNENDED_IMPORT_STATUSES = [
  'uploaded',
  'parsing',
  'needs_mapping',
  'validating',
  'preview_ready',
  'committing',
  'paused',
] as const;

export type PurgeCounts = Partial<Record<CompanyPurgePhase, number>>;

export interface FenceInput {
  companyId: CompanyId;
  reasonCode: DeletionReasonCode;
  requestId: string;
  operatorEmail: string;
  /** What the dry run counted, for the operator audit entry. */
  counts: PurgeCounts;
  nowMs: number;
}

/** What the fence transaction read. */
export interface FenceView {
  company: { status: string; createdBy: string | undefined } | undefined;
  tombstone: { status: string; phase: string } | undefined;
  jobs: ReadonlyArray<{ id: string; status: string; lastMovedMs: number }>;
  /** The creator's `companiesCreatedCount`; undefined when their profile is gone. */
  creatorCount: number | undefined;
}

export type FencePlan =
  | { kind: 'refused'; reason: 'not_found' | 'import_committing' }
  | { kind: 'resume'; phase: CompanyPurgePhase }
  | { kind: 'already_done' }
  | {
      kind: 'fence';
      /** Open, paused or stalled imports, cancelled in the fence (their chains then stop). */
      cancelJobs: string[];
      /** The creator's new count (Q8: the slot returned, never below 0); undefined: skip. */
      creatorCount: number | undefined;
    };

const isPhase = (value: string): value is CompanyPurgePhase =>
  (COMPANY_PURGE_PHASES as readonly string[]).includes(value);

/** Decides the fence from what it read (§5.5 step 1). Reads first, so this writes nothing. */
export function planFence(view: FenceView, nowMs: number): FencePlan {
  if (view.tombstone !== undefined) {
    if (view.tombstone.status === 'done') return { kind: 'already_done' };
    return {
      kind: 'resume',
      phase: isPhase(view.tombstone.phase) ? view.tombstone.phase : 'mirrors',
    };
  }
  if (view.company === undefined) return { kind: 'refused', reason: 'not_found' };
  const busy = view.jobs.some(
    (job) => job.status === 'committing' && nowMs - job.lastMovedMs < BUSY_IMPORT_MS,
  );
  if (busy) return { kind: 'refused', reason: 'import_committing' };
  return {
    kind: 'fence',
    cancelJobs: view.jobs.map((job) => job.id),
    creatorCount: view.creatorCount === undefined ? undefined : Math.max(0, view.creatorCount - 1),
  };
}

/** Writes and checkpoints of the purge; the Admin store, or the unit tests' fake. */
export interface PurgeWriter {
  /** The tombstone's status and next phase, re-read before every phase. */
  tombstone(companyId: CompanyId): Promise<{ status: string; phase: string } | undefined>;
  /** Deletes `users/{uid}/memberships/{cid}` for every member, active or removed. */
  deleteMirrors(companyId: CompanyId): Promise<number>;
  /** Counts, then recursively deletes, one company subcollection (§7.2). */
  deleteSubcollection(companyId: CompanyId, name: string): Promise<number>;
  /** Deletes the company document; 1 if it existed. */
  deleteCompanyDoc(companyId: CompanyId): Promise<number>;
  /** Deletes every file under one prefix; how many there were. */
  deleteStorage(prefix: string): Promise<number>;
  checkpoint(
    companyId: CompanyId,
    next: { phase: CompanyPurgePhase; counts: PurgeCounts; done: boolean; nowMs: number },
  ): Promise<void>;
}

export class PurgeStopped extends Error {
  override readonly name = 'PurgeStopped';
  constructor(
    readonly phase: CompanyPurgePhase,
    readonly code: string,
  ) {
    super(`purge stopped at ${phase}`);
  }
}

const EXTRA = COMPANY_PURGE_EXTRA_PHASES as readonly string[];

/**
 * Runs the phases from the tombstone's, each idempotent, checkpointing after each (§5.5 step 2).
 * Refuses to delete anything unless the tombstone says `purging` (§7.2: the tombstone is the
 * fence). A failure stops with PurgeStopped; the same command resumes from that phase.
 */
export async function runPurge(
  writer: PurgeWriter,
  companyId: CompanyId,
  now: () => number,
  report: (phase: CompanyPurgePhase, count: number) => void,
): Promise<PurgeCounts> {
  const first = await writer.tombstone(companyId);
  if (first?.status !== 'purging' || !isPhase(first.phase)) {
    throw new PurgeStopped('mirrors', 'no_tombstone');
  }
  const counts: PurgeCounts = {};
  for (let i = COMPANY_PURGE_PHASES.indexOf(first.phase); i < COMPANY_PURGE_PHASES.length; i += 1) {
    const phase = COMPANY_PURGE_PHASES[i] as CompanyPurgePhase;
    const current = await writer.tombstone(companyId);
    if (current?.status !== 'purging') throw new PurgeStopped(phase, 'no_tombstone');
    let count: number;
    try {
      if (phase === 'mirrors') count = await writer.deleteMirrors(companyId);
      else if (phase === 'company') count = await writer.deleteCompanyDoc(companyId);
      else if (phase === 'storage') {
        count = 0;
        for (const prefix of companyStoragePrefixes(companyId)) {
          count += await writer.deleteStorage(prefix);
        }
      } else if (!EXTRA.includes(phase)) {
        count = await writer.deleteSubcollection(companyId, phase);
      } else count = 0;
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      throw new PurgeStopped(
        phase,
        typeof code === 'number' || (typeof code === 'string' && /^[\w/.-]{1,40}$/.test(code))
          ? String(code)
          : 'error',
      );
    }
    counts[phase] = count;
    report(phase, count);
    const next = COMPANY_PURGE_PHASES[i + 1];
    await writer.checkpoint(companyId, {
      phase: next ?? phase,
      counts: { [phase]: count },
      done: next === undefined,
      nowMs: now(),
    });
  }
  return counts;
}
