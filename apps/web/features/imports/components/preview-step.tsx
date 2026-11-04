'use client';

import {
  REFERENCE_KINDS,
  type CompanyId,
  type Currency,
  type FieldWithId,
  type ImportJobDoc,
  type ImportRowOutcome,
} from '@pilotbin/shared';
import { useId, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { newRequestId } from '../../../lib/ids';
import { runPreview } from '../api/imports-client';
import { saveProblemReport } from '../download-report';
import { importMessage } from '../import-messages';
import { IMPORT_TEXT, importBlocker, OUTCOME_ORDER } from '../import-text';
import { PreviewRows } from './preview-rows';
import { StepFrame } from './step-frame';

const P = IMPORT_TEXT.preview;
const NAMES_SHOWN = 10;

/**
 * The Preview step (D-159 §5.5): the counts as tabs (one row document per page), the names that
 * will be added, the problem report, and Change options. What would keep Import off (nothing to
 * import, over the plan, over a day old) is said here; Import and its confirm sheet are slice 6b.
 */
export function PreviewStep({
  companyId,
  jobId,
  job,
  fields,
  currency,
  nowMs,
  canWrite,
  readOnlyNotice,
  onEdit,
  onCancel,
}: {
  companyId: CompanyId;
  jobId: string;
  job: ImportJobDoc;
  fields: readonly FieldWithId[];
  currency: Currency;
  nowMs: number;
  canWrite: boolean;
  readOnlyNotice: string;
  onEdit: () => void;
  onCancel: () => void;
}) {
  const summary = job.summary;
  const config = job.config;
  const id = useId();
  const [tab, setTab] = useState<ImportRowOutcome>(
    OUTCOME_ORDER.find((o) => (summary?.[o] ?? 0) > 0) ?? 'new',
  );
  const [busy, setBusy] = useState<'report' | 'rerun' | null>(null);
  const [notice, setNotice] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  if (summary === undefined || config === undefined) return null;

  const blocker = importBlocker(summary, job.previewAt?.toMillis() ?? 0, nowMs);
  const expired = blocker === P.expired;
  const act = (kind: 'report' | 'rerun', work: () => Promise<unknown>, done?: string) => {
    setBusy(kind);
    setNotice(null);
    work()
      .then(() => {
        if (done !== undefined) setNotice({ tone: 'success', text: done });
      })
      .catch((failure: unknown) => {
        setNotice({ tone: 'error', text: importMessage(failure) });
      })
      .finally(() => {
        setBusy(null);
      });
  };

  return (
    <StepFrame
      step="preview"
      heading={IMPORT_TEXT.headings.preview}
      fileName={job.file.name}
      onCancel={onCancel}
      cancelOffReason={canWrite ? null : readOnlyNotice}
    >
      {!canWrite ? <FormAlert tone="warning">{readOnlyNotice}</FormAlert> : null}
      {REFERENCE_KINDS.map((kind) => {
        const names = summary.newReferences[kind];
        if (names.length === 0) return null;
        return (
          <p key={kind} className="rounded-control bg-info-bg px-4 py-3 text-info-fg">
            {P.newRefs(names.length, kind, names.slice(0, NAMES_SHOWN))}
          </p>
        );
      })}
      {summary.decimalAsk === undefined ? null : (
        <FormAlert tone="info">{IMPORT_TEXT.options.decimalQuestion(summary.decimalAsk)}</FormAlert>
      )}
      <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start">
        <section className="flex min-w-0 flex-col gap-3">
          <div
            role="group"
            aria-label={P.tabs}
            className="grid grid-cols-2 gap-1 rounded-[1.375rem] bg-border p-1 sm:inline-flex sm:self-start sm:rounded-full"
          >
            {OUTCOME_ORDER.map((outcome) => {
              const selected = outcome === tab;
              return (
                <button
                  key={outcome}
                  type="button"
                  id={`${id}-${outcome}`}
                  aria-pressed={selected}
                  onClick={() => {
                    setTab(outcome);
                  }}
                  className={`min-h-11 rounded-full px-4 text-sm whitespace-nowrap ${
                    selected
                      ? 'bg-primary font-extrabold text-on-primary'
                      : 'font-bold text-fg hover:bg-surface'
                  }`}
                >
                  {P.outcomes[outcome]} {summary[outcome].toLocaleString('en-US')}
                </button>
              );
            })}
          </div>
          <div role="region" aria-labelledby={`${id}-${tab}`}>
            <PreviewRows
              key={tab}
              companyId={companyId}
              jobId={jobId}
              outcome={tab}
              pageCount={summary.docs[tab]}
              mapping={config.mapping}
              fields={fields}
              currency={currency}
            />
          </div>
        </section>
        <aside className="flex flex-col gap-3">
          {blocker === null ? null : <FormAlert tone="info">{blocker}</FormAlert>}
          {notice === null ? null : <FormAlert tone={notice.tone}>{notice.text}</FormAlert>}
          {summary.problem > 0 ? (
            <Button
              variant="secondary"
              busy={busy === 'report'}
              onClick={() => {
                act('report', () => saveProblemReport(companyId, jobId), P.downloaded);
              }}
            >
              {P.download}
            </Button>
          ) : null}
          {summary.reportTruncated ? <p className="text-sm text-fg-muted">{P.truncated}</p> : null}
          {expired && canWrite ? (
            <Button
              variant="primary"
              busy={busy === 'rerun'}
              onClick={() => {
                act('rerun', () => runPreview(companyId, jobId, newRequestId(), config));
              }}
            >
              {P.runAgain}
            </Button>
          ) : null}
          <Button variant="secondary" disabled={!canWrite} onClick={onEdit}>
            {P.changeOptions}
          </Button>
          <p className="text-sm text-fg-muted">{P.nextSlice}</p>
        </aside>
      </div>
    </StepFrame>
  );
}
