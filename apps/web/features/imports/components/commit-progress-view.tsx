'use client';

import type { CompanyId, ImportJobDoc } from '@pilotbin/shared';
import { useEffect, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { useAuth } from '../../auth/auth-provider';
import { FormAlert } from '../../../components/ui/form-alert';
import { newRequestId } from '../../../lib/ids';
import { resumeImport } from '../api/imports-client';
import { announcementDue, commitNumbers, isStalled, pausedText } from '../commit-progress';
import { importMessage } from '../import-messages';
import { IMPORT_TEXT } from '../import-text';
import { ProgressBar } from './progress-bar';
import { CancelImportSheet } from './cancel-import-sheet';
import { newNamesParts } from './confirm-import-sheet';
import { StepFrame } from './step-frame';

const T = IMPORT_TEXT.progress;

/**
 * A commit under way, or paused (D-159 §7). "Imported 600 of 1,000 rows" and a bar; a screen
 * reader hears it at most every 10 seconds, and at each quarter. Stop import (confirmed: what is
 * imported stays). Resume when paused, with why, or when nothing has moved for 15 minutes; the
 * server decides both, and the job's status moves the page on.
 */
export function CommitProgressView({
  companyId,
  jobId,
  job,
  nowMs,
  canWrite,
  readOnlyNotice,
}: {
  companyId: CompanyId;
  jobId: string;
  job: ImportJobDoc;
  nowMs: number;
  canWrite: boolean;
  readOnlyNotice: string;
}) {
  const auth = useAuth();
  const viewerUid = auth.status === 'signed_in' ? auth.user.uid : null;
  const numbers = commitNumbers(job);
  const line = T.line(numbers.done, numbers.total);
  const paused = job.status === 'paused';
  const stalled = isStalled(job, nowMs);
  const [announced, setAnnounced] = useState('');
  const last = useRef<{ percent: number; at: number } | null>(null);
  const [stopping, setStopping] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const next = { percent: numbers.percent, at: Date.now() };
    if (!announcementDue(last.current, next)) return;
    last.current = next;
    setAnnounced(line);
  }, [line, numbers.percent]);

  const resume = () => {
    setResuming(true);
    setError(null);
    resumeImport(companyId, jobId, newRequestId())
      .catch((failure: unknown) => {
        setError(importMessage(failure));
      })
      .finally(() => {
        setResuming(false);
      });
  };
  const reason = job.progress?.pausedReason;
  const names = job.summary === undefined ? [] : newNamesParts(job.summary);
  const trouble = [
    numbers.changedMeanwhile > 0 ? T.changed(numbers.changedMeanwhile) : null,
    numbers.notImported > 0 ? T.notImported(numbers.notImported) : null,
  ].filter((part): part is string => part !== null);

  return (
    <StepFrame step={null} heading={paused ? T.pausedHeading : T.heading} fileName={job.file.name}>
      {!canWrite ? <FormAlert tone="warning">{readOnlyNotice}</FormAlert> : null}
      {paused && reason !== undefined ? (
        <FormAlert tone="warning">
          {pausedText(reason, job.committedByName, viewerUid === job.committedBy)}
        </FormAlert>
      ) : null}
      {stalled ? <FormAlert tone="info">{T.stalled}</FormAlert> : null}
      <section className="flex flex-col gap-3 rounded-card border border-border bg-surface p-5">
        <p className="text-lg font-bold text-fg">{line}</p>
        <p role="status" aria-live="polite" className="sr-only">
          {announced}
        </p>
        <ProgressBar percent={numbers.percent} label={line} />
        {numbers.references && names.length > 0 ? (
          <p className="text-fg-muted">{T.names(names)}</p>
        ) : null}
        {trouble.length === 0 ? null : <p className="text-fg-muted">{trouble.join(' · ')}</p>}
        {paused ? null : (
          // Stalled, it may have stopped: "keeps going" would mislead (the 6b review).
          <p className="text-sm text-fg-muted">{stalled ? T.mayHaveStopped : T.leave}</p>
        )}
      </section>
      {error === null ? null : <FormAlert tone="error">{error}</FormAlert>}
      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
        <Button
          variant="secondary"
          className="sm:w-auto"
          disabled={!canWrite}
          onClick={() => {
            setStopping(true);
          }}
        >
          {T.stop}
        </Button>
        {paused || stalled ? (
          <div className="flex flex-col gap-1 sm:items-end">
            <Button
              variant="attention"
              className="sm:w-auto"
              busy={resuming}
              disabled={!canWrite}
              aria-describedby="resume-hint"
              onClick={resume}
            >
              {T.resume}
            </Button>
            <p id="resume-hint" className="text-sm text-fg-muted">
              {T.resumeHint}
            </p>
          </div>
        ) : null}
      </div>
      <CancelImportSheet
        companyId={companyId}
        jobId={jobId}
        open={stopping}
        stopping={{ done: numbers.done, left: Math.max(0, numbers.total - numbers.done) }}
        onClose={() => {
          setStopping(false);
        }}
        onCancelled={() => {
          setStopping(false);
        }}
      />
    </StepFrame>
  );
}
