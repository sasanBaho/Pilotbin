'use client';

import { formatQuantity, type CompanyId, type ImportJobDoc } from '@pilotbin/shared';
import Link from 'next/link';
import { useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { formatDateTime } from '../../../lib/format/dates';
import { companyHref } from '../../../lib/routes/company-href';
import { resultHeading, shortageText } from '../commit-progress';
import { saveProblemReport } from '../download-report';
import { importMessage } from '../import-messages';
import { IMPORT_TEXT } from '../import-text';
import { ResultRows } from './result-rows';
import { StepFrame } from './step-frame';

const R = IMPORT_TEXT.result;
const LINK =
  'inline-flex min-h-12 items-center justify-center rounded-full border border-border-strong bg-surface px-5 font-bold text-fg hover:bg-surface-sunken';

/**
 * The result (D-159 §8): the counts, the items it left low or out (linking to them and to low
 * items), the first rows changed meanwhile or not imported, and the problem report. A stopped
 * commit says what stays. Read with the job (`result`, D-159 §9); a job finished before `result`
 * existed shows its progress counts.
 */
export function ImportResultView({
  companyId,
  jobId,
  job,
  timeZone,
}: {
  companyId: CompanyId;
  jobId: string;
  job: ImportJobDoc;
  timeZone: string | null;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const result = job.result;
  const progress = job.progress;
  const stopped = job.status === 'cancelled';
  const at = (job.completedAt ?? job.cancelledAt ?? job.updatedAt).toMillis();
  const who = job.committedByName ?? job.createdByName ?? 'Someone';
  const tiles: Array<[number, string]> =
    result !== undefined && !stopped
      ? [
          [result.created, R.tiles.created],
          [result.updated, R.tiles.updated],
          [result.changedMeanwhile, R.tiles.changed],
          [result.notImported, R.tiles.notImported],
        ]
      : [
          [progress?.applied ?? 0, R.tiles.imported],
          [progress?.conflicts ?? 0, R.tiles.changed],
          [progress?.failed ?? 0, R.tiles.notImported],
        ];
  const shortage = result === undefined ? '' : shortageText(result.lowCount, result.outCount);
  const reportRows = result?.reportRows ?? job.summary?.reportRows ?? 0;

  const download = () => {
    setBusy(true);
    setNotice(null);
    saveProblemReport(companyId, jobId)
      .then(() => {
        setNotice({ tone: 'success', text: IMPORT_TEXT.preview.downloaded });
      })
      .catch((failure: unknown) => {
        setNotice({ tone: 'error', text: importMessage(failure) });
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <StepFrame step={null} heading={resultHeading(job.status)} fileName={job.file.name}>
      <p className="-mt-3 text-fg-muted">
        {who} · {formatDateTime(at, timeZone)}
      </p>
      {stopped ? <FormAlert tone="info">{R.stopped}</FormAlert> : null}
      <section aria-label={R.counts}>
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {tiles.map(([count, label]) => (
            <li
              key={label}
              className="flex flex-col rounded-card border border-border bg-surface p-4"
            >
              <span className="text-2xl font-extrabold text-fg tabular-nums">
                {count.toLocaleString('en-US')}
              </span>
              <span className="text-sm font-semibold text-fg-muted">{label}</span>
            </li>
          ))}
        </ul>
        {result !== undefined && result.changedMeanwhile > 0 && result.notImported > 0 ? (
          <p className="mt-2 text-sm text-fg-muted">{R.tilesNote}</p>
        ) : null}
      </section>
      {result !== undefined && shortage !== '' ? (
        <section className="flex flex-col gap-3 rounded-card border border-border bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-bold text-fg">{shortage}</h2>
            <Link
              href={companyHref(companyId, 'items', { show: 'low' })}
              className="font-semibold text-link underline underline-offset-2"
            >
              {R.showLow}
            </Link>
          </div>
          <ul className="flex flex-col gap-1">
            {result.items.map((it) => (
              <li key={it.itemId} className="text-fg">
                <Link
                  href={companyHref(companyId, 'item', { item: it.itemId })}
                  className="font-semibold text-link underline underline-offset-2"
                >
                  {it.itemName}
                </Link>
                <span className="text-fg-muted">
                  {' — '}
                  {it.quantity <= 0
                    ? R.out
                    : `${formatQuantity(it.quantity, 3)}${it.minQuantity === null ? '' : ` (${R.min(formatQuantity(it.minQuantity, 3))})`}`}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {result === undefined ? null : (
        <ResultRows
          companyId={companyId}
          jobId={jobId}
          mapping={job.config?.mapping ?? {}}
          result={result}
          previewProblems={job.summary?.problem ?? 0}
        />
      )}
      {notice === null ? null : <FormAlert tone={notice.tone}>{notice.text}</FormAlert>}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {reportRows > 0 ? (
          <Button variant="secondary" className="sm:w-auto" busy={busy} onClick={download}>
            {IMPORT_TEXT.preview.download}
          </Button>
        ) : null}
        <Link href={companyHref(companyId, 'items')} className={LINK}>
          {R.viewItems}
        </Link>
        <Link href={companyHref(companyId, 'imports')} className={LINK}>
          {R.pastImports}
        </Link>
      </div>
    </StepFrame>
  );
}
