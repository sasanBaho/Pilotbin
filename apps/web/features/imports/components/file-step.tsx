'use client';

import type { CompanyId } from '@pilotbin/shared';
import { Upload } from 'lucide-react';
import Link from 'next/link';
import { useId, useRef, useState, type DragEvent } from 'react';

import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { Spinner } from '../../../components/ui/spinner';
import { companyHref } from '../../../lib/routes/company-href';
import { cancelImport } from '../api/imports-client';
import {
  ImportUploadFailed,
  newImportSession,
  sendImportFile,
  type ImportSession,
} from '../api/send-import-file';
import { checkChosenFile } from '../chosen-file';
import { importMessage, openImportJobId } from '../import-messages';
import { IMPORT_TEXT } from '../import-text';
import { newRequestId } from '../../../lib/ids';

type Sending = { state: 'idle' } | { state: 'sending'; percent: number | null };

const sameFile = (a: File, b: File) =>
  a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;

/**
 * The File step (D-159 §5.1): a real file input (keyboard and screen readers), a drop zone from
 * 640 px, the hints checked in the browser, then the job, the upload and the read. `reading` is
 * the job's own `parsing`; `notice` is why the last file failed. A job left `uploaded` by an
 * earlier visit (`staleJobId`, its file gone from this tab) is cancelled before a new one starts.
 */
export function FileStep({
  companyId,
  reading,
  notice,
  staleJobId,
  canWrite,
  readOnlyNotice,
  onJob,
}: {
  companyId: CompanyId;
  reading: boolean;
  notice: string | null;
  staleJobId: string | null;
  canWrite: boolean;
  readOnlyNotice: string;
  onJob: (jobId: string) => void;
}) {
  const inputId = useId();
  const hintId = `${inputId}-hint`;
  const session = useRef<{ file: File; session: ImportSession } | null>(null);
  const [sending, setSending] = useState<Sending>({ state: 'idle' });
  const [error, setError] = useState<{ text: string; openJobId: string | null } | null>(null);
  const [dragging, setDragging] = useState(false);

  async function send(file: File) {
    const checked = checkChosenFile(file);
    if ('message' in checked) {
      setError({ text: checked.message, openJobId: null });
      return;
    }
    // The same file chosen again after a failed try keeps its requests: a new job would be
    // refused while the first one holds the lock (IMPORT_IN_PROGRESS).
    const current =
      session.current !== null && sameFile(session.current.file, file)
        ? session.current
        : { file, session: newImportSession() };
    session.current = current;
    setError(null);
    setSending({ state: 'sending', percent: null });
    try {
      if (staleJobId !== null && current.session.attempts === 0) {
        await cancelImport(companyId, staleJobId, newRequestId()).catch(() => undefined);
      }
      await sendImportFile(companyId, file, checked.kind, current.session, {
        onJob,
        onPercent: (percent) => {
          setSending({ state: 'sending', percent });
        },
      });
    } catch (failure) {
      setError({
        text:
          failure instanceof ImportUploadFailed
            ? IMPORT_TEXT.file.uploadFailed
            : importMessage(failure),
        openJobId: openImportJobId(failure),
      });
    } finally {
      setSending({ state: 'idle' });
    }
  }

  const choose = (files: FileList | null) => {
    const file = files?.[0];
    if (file !== undefined) void send(file);
  };
  const onDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setDragging(false);
    if (canWrite && sending.state === 'idle') choose(event.dataTransfer.files);
  };

  if (reading || sending.state === 'sending') {
    const percent = sending.state === 'sending' ? sending.percent : null;
    return (
      <div className="flex flex-col gap-3 rounded-card border border-border bg-surface p-5">
        <p role="status" className="flex items-center gap-2 font-semibold text-fg">
          <Spinner />
          {reading || percent === null || percent >= 100
            ? IMPORT_TEXT.file.reading
            : IMPORT_TEXT.file.uploading(percent)}
        </p>
        {percent === null || reading ? null : (
          <progress
            className="h-2 w-full accent-attention"
            max={100}
            value={percent}
            aria-label={IMPORT_TEXT.file.uploading(percent)}
          />
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {!canWrite ? <FormAlert tone="warning">{readOnlyNotice}</FormAlert> : null}
      {notice === null ? null : <FormAlert tone="error">{notice}</FormAlert>}
      {error === null ? null : (
        <div className="flex flex-col gap-2">
          <FormAlert tone="error">{error.text}</FormAlert>
          {error.openJobId === null ? null : (
            <Link
              href={companyHref(companyId, 'importJob', { job: error.openJobId })}
              className="inline-flex min-h-11 items-center self-start font-semibold text-link underline underline-offset-2"
            >
              {IMPORT_TEXT.file.openIt}
            </Link>
          )}
        </div>
      )}
      <p id={hintId} className="text-fg-muted">
        {IMPORT_TEXT.file.hint}
      </p>
      <label
        htmlFor={inputId}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => {
          setDragging(false);
        }}
        onDrop={onDrop}
        className={`flex min-h-40 flex-col items-center justify-center gap-2 rounded-card border-2 border-dashed p-6 text-center has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--color-focus-outer)] ${
          canWrite
            ? 'cursor-pointer bg-surface hover:bg-surface-sunken'
            : 'cursor-not-allowed bg-disabled-bg'
        } ${dragging ? 'border-attention' : 'border-control-border'}`}
      >
        <Icon icon={Upload} className="size-7 text-fg-muted" />
        <span className="text-lg font-bold text-fg">{IMPORT_TEXT.file.choose}</span>
        <span className="hidden text-sm text-fg-muted sm:block">{IMPORT_TEXT.file.drop}</span>
        <input
          id={inputId}
          type="file"
          className="sr-only"
          accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          aria-describedby={hintId}
          disabled={!canWrite}
          onChange={(event) => {
            choose(event.target.files);
            event.target.value = '';
          }}
        />
      </label>
    </div>
  );
}
