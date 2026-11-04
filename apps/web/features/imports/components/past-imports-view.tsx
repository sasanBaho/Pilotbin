'use client';

import type { QueryDocumentSnapshot } from 'firebase/firestore';
import { FileSpreadsheet } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { getDb } from '../../../lib/firebase/client';
import { formatDateTime } from '../../../lib/format/dates';
import { companyHref } from '../../../lib/routes/company-href';
import { useActiveCompany } from '../../company/company-context';
import {
  useCompanyEntitlement,
  useReadOnlyText,
  writesAllowed,
} from '../../company/entitlement-context';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { IMPORT_MESSAGES } from '../import-messages';
import { importCountsText } from '../import-steps';
import { IMPORT_TEXT } from '../import-text';
import { fetchPastImports, type ListedImport } from '../queries/import-reads';
import { ImportPill } from './import-pill';

/**
 * Items → Import (D-159 §3), managers only, as wide as Items so the two line up: Import items and Past imports, newest first, 25 a
 * page. A read-only company keeps the list (reading is `read` class) with Import items off and
 * why. An employee gets the notice and no reads.
 */
export function PastImportsView() {
  const { role } = useActiveCompany();
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-5">
      {role === 'manager' ? (
        <PastImports />
      ) : (
        <>
          <ImportTitle />
          <FormAlert tone="info">{IMPORT_MESSAGES.managersOnly}</FormAlert>
        </>
      )}
    </main>
  );
}

function ImportTitle() {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h1 className="text-3xl leading-tight font-extrabold tracking-tight text-fg sm:text-4xl">
        {IMPORT_TEXT.title}
      </h1>
      <p className="text-fg-muted">{IMPORT_TEXT.intro}</p>
    </div>
  );
}

type Listing =
  | { state: 'loading' }
  | { state: 'error' }
  | { state: 'ready'; entries: ListedImport[]; cursor: QueryDocumentSnapshot | null };

function PastImports() {
  const { companyId } = useActiveCompany();
  const { entitlement } = useCompanyEntitlement();
  const readOnly = useReadOnlyText();
  const canWrite = writesAllowed(entitlement);
  const [listing, setListing] = useState<Listing>({ state: 'loading' });
  const [more, setMore] = useState(false);

  const load = useCallback(() => {
    setListing({ state: 'loading' });
    fetchPastImports(getDb(), companyId, null).then(
      (page) => {
        setListing({ state: 'ready', ...page });
      },
      () => {
        setListing({ state: 'error' });
      },
    );
  }, [companyId]);
  useEffect(load, [load]);

  const showMore = () => {
    if (listing.state !== 'ready' || listing.cursor === null) return;
    setMore(true);
    fetchPastImports(getDb(), companyId, listing.cursor)
      .then((page) => {
        setListing({
          state: 'ready',
          entries: [...listing.entries, ...page.entries],
          cursor: page.cursor,
        });
      })
      .catch(() => undefined)
      .finally(() => {
        setMore(false);
      });
  };

  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <ImportTitle />
        {canWrite ? (
          <Link
            href={companyHref(companyId, 'importJob')}
            className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-go px-5 font-bold text-on-go hover:bg-go-hover"
          >
            {IMPORT_TEXT.start}
          </Link>
        ) : (
          <Button variant="add" disabled className="sm:w-auto">
            {IMPORT_TEXT.start}
          </Button>
        )}
      </div>
      {!canWrite ? <FormAlert tone="warning">{readOnly('import')}</FormAlert> : null}
      <section aria-labelledby="past-imports" className="flex flex-col gap-3">
        <h2 id="past-imports" className="px-1 text-sm font-extrabold text-fg-muted uppercase">
          {IMPORT_TEXT.pastImports}
        </h2>
        {listing.state === 'loading' ? (
          <p role="status" className="text-fg-muted">
            Loading…
          </p>
        ) : listing.state === 'error' ? (
          <div className="flex flex-col gap-3">
            <FormAlert tone="error">{IMPORT_TEXT.loadFailed}</FormAlert>
            <Button variant="secondary" className="sm:w-auto sm:self-start" onClick={load}>
              {IMPORT_TEXT.tryAgain}
            </Button>
          </div>
        ) : listing.entries.length === 0 ? (
          <p className="rounded-card border border-border bg-surface p-5 text-fg-muted">
            {IMPORT_TEXT.empty}
          </p>
        ) : (
          <PastImportList entries={listing.entries} />
        )}
        {listing.state === 'ready' && listing.cursor !== null ? (
          <Button
            variant="secondary"
            className="sm:w-auto sm:self-center"
            busy={more}
            onClick={showMore}
          >
            {IMPORT_TEXT.showMore}
          </Button>
        ) : null}
      </section>
    </>
  );
}

function PastImportList({ entries }: { entries: ListedImport[] }) {
  const { companyId } = useActiveCompany();
  const { timeZone } = useCompanyHeader(companyId);
  return (
    <ul className="divide-y divide-border rounded-card border border-border bg-surface">
      {entries.map(({ id, job }) => {
        const counts = importCountsText(job);
        return (
          <li key={id}>
            <Link
              href={companyHref(companyId, 'importJob', { job: id })}
              className="flex min-h-16 items-start gap-3 px-4 py-3 hover:bg-surface-sunken sm:px-5"
            >
              <span className="mt-0.5 flex size-10 flex-none items-center justify-center rounded-control bg-tile text-tile-fg">
                <Icon icon={FileSpreadsheet} className="size-5" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <span className="min-w-0 truncate font-bold text-fg">{job.file.name}</span>
                  <ImportPill job={job} />
                </span>
                <span className="text-sm text-fg-muted">
                  {job.createdByName ?? 'Someone'} ·{' '}
                  {formatDateTime(job.createdAt.toMillis(), timeZone)}
                  {counts === '' ? '' : ` · ${counts}`}
                </span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
