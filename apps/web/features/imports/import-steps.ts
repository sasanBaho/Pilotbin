import type { ImportJobDoc, ImportJobStatus } from '@pilotbin/shared';

/**
 * Where one import's page is (D-159 §4), from the job's status alone, so a reload, a second tab or
 * another manager lands on the same step:
 * - `file` before the file is read (and again after a reload that lost the upload);
 * - `mapping`: Sheet, Columns and Options, which the page moves through on its own;
 * - `importing` while committing or paused; `finished` once a commit ended, a stopped one too;
 * - `ended`: cancelled before any commit, or expired.
 */
export type ImportStage =
  | 'file'
  | 'reading'
  | 'mapping'
  | 'checking'
  | 'preview'
  | 'importing'
  | 'finished'
  | 'failed'
  | 'ended';

export function stageOf(
  job: Pick<ImportJobDoc, 'status' | 'committedAt'> | { status: ImportJobStatus } | null,
): ImportStage {
  if (job === null) return 'file';
  switch (job.status) {
    case 'uploaded':
      return 'file';
    case 'parsing':
      return 'reading';
    case 'needs_mapping':
      return 'mapping';
    case 'validating':
      return 'checking';
    case 'preview_ready':
      return 'preview';
    case 'committing':
    case 'paused':
      return 'importing';
    case 'completed':
    case 'completed_with_errors':
      return 'finished';
    case 'cancelled':
      return 'committedAt' in job && job.committedAt !== undefined ? 'finished' : 'ended';
    case 'failed':
      return 'failed';
    case 'expired':
      return 'ended';
  }
}

/** The steps before the commit, as the header names them ("Step 3 of 5 · Columns"). */
export const IMPORT_STEP_TITLES = ['File', 'Sheet', 'Columns', 'Options', 'Preview'] as const;
export type ImportStepKey = 'file' | 'sheet' | 'columns' | 'options' | 'preview';
const STEP_ORDER: readonly ImportStepKey[] = ['file', 'sheet', 'columns', 'options', 'preview'];

export const stepNumberOf = (step: ImportStepKey) => STEP_ORDER.indexOf(step) + 1;
export const stepTitleOf = (step: ImportStepKey) => IMPORT_STEP_TITLES[STEP_ORDER.indexOf(step)];

export type ImportPillTone = 'plain' | 'progress' | 'attention' | 'done';

const percentOf = (job: ImportJobDoc) => {
  const p = job.progress;
  if (p === undefined || p.docsTotal === 0) return 0;
  return Math.floor((p.nextDoc / p.docsTotal) * 100);
};

/** A job's status on Past imports, in words (D-159 §3); colour never carries it alone. */
export function importStatusLabel(job: ImportJobDoc): { text: string; tone: ImportPillTone } {
  switch (job.status) {
    case 'committing':
      return { text: `Importing… ${String(percentOf(job))}%`, tone: 'progress' };
    case 'paused':
      return { text: 'Paused', tone: 'attention' };
    case 'completed':
      return { text: 'Finished', tone: 'done' };
    case 'completed_with_errors':
      return { text: 'Finished with problems', tone: 'attention' };
    case 'cancelled':
      return { text: 'Cancelled', tone: 'plain' };
    case 'failed':
      return { text: 'Couldn’t read the file', tone: 'plain' };
    case 'expired':
      return { text: 'Expired', tone: 'plain' };
    default:
      return { text: 'Not imported yet', tone: 'plain' };
  }
}

const plural = (n: number, one: string, many = one) => `${String(n)} ${n === 1 ? one : many}`;

/**
 * The counts under a Past imports row: what a finished commit did (its `result`), how far a stopped
 * one got, or what the preview found.
 */
export function importCountsText(job: ImportJobDoc): string {
  const progress = job.progress;
  if (job.status === 'cancelled' && job.committedAt !== undefined && progress !== undefined) {
    const done = progress.applied + progress.skipped + progress.conflicts + progress.failed;
    return `Stopped after ${plural(done, 'row', 'rows')}`;
  }
  const r = job.result;
  if (r !== undefined) {
    return [
      r.created > 0 ? `${String(r.created)} new` : null,
      r.updated > 0 ? `${String(r.updated)} updated` : null,
      r.changedMeanwhile > 0 ? `${String(r.changedMeanwhile)} changed meanwhile` : null,
      r.notImported > 0 ? `${String(r.notImported)} not imported` : null,
    ]
      .filter((part): part is string => part !== null)
      .join(', ');
  }
  const s = job.summary;
  if (s === undefined) return '';
  return [
    s.new > 0 ? `${String(s.new)} new` : null,
    s.updated > 0 ? `${String(s.updated)} updated` : null,
    s.problem > 0 ? `${String(s.problem)} with problems` : null,
  ]
    .filter((part): part is string => part !== null)
    .join(', ');
}
