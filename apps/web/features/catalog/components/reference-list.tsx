'use client';

import type { CompanyId, ReferenceKind } from '@pilotbin/shared';
import { useEffect, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { ConfirmDialog, type ConfirmRequest } from '../../members/components/confirm-dialog';
import { changesEntitlement } from '../../members/member-errors';
import { archiveReferenceEntry, restoreReferenceEntry } from '../api/catalog-client';
import { CATALOG_MESSAGES, catalogActionMessage, NOUNS } from '../catalog-errors';
import { useReferenceEntries, type ReferenceEntry } from '../queries/use-reference-entries';
import { EntryDialog, type EntryDialogRequest } from './entry-dialog';

type Notice = { tone: 'error' | 'success'; text: string };

const ARCHIVE_BODY: Record<ReferenceKind, string> = {
  category: 'Items in it keep it. You can’t pick it for new items until you restore it.',
  supplier:
    'Items keep it as their supplier. You can’t pick it for new items until you restore it.',
  location: 'Items there keep it. You can’t pick it for new items until you restore it.',
};

/** A supplier's contact line, or a location's notes: what tells two entries apart at a glance. */
function details(entry: ReferenceEntry): string | undefined {
  const contact = [entry.contactName, entry.email, entry.phone].filter(Boolean).join(' · ');
  return contact !== '' ? contact : entry.notes;
}

/**
 * One kind's list (D-073): add, edit and archive active entries; restore archived ones. There
 * is no delete (FR-REF-04). Read-only companies see the lists with every action off.
 */
export function ReferenceList({
  companyId,
  kind,
  canWrite,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  kind: ReferenceKind;
  canWrite: boolean;
  onEntitlementChange: () => void;
}) {
  const entries = useReferenceEntries(companyId, kind);
  const [dialog, setDialog] = useState<EntryDialogRequest | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const noun = NOUNS[kind];

  useEffect(() => {
    if (notice?.tone === 'error') noticeRef.current?.focus();
  }, [notice]);

  async function act(entry: ReferenceEntry, action: () => Promise<unknown>, done: string) {
    setNotice(null);
    try {
      await action();
      setNotice({ tone: 'success', text: done });
    } catch (error) {
      if (changesEntitlement(error)) onEntitlementChange();
      setNotice({ tone: 'error', text: catalogActionMessage(error, kind, entry.name) });
    }
  }

  function askArchive(entry: ReferenceEntry) {
    setConfirm({
      title: `Archive “${entry.name}”?`,
      body: `${ARCHIVE_BODY[kind]} Its name stays reserved.`,
      confirmLabel: 'Archive',
      busyLabel: 'Archiving…',
      run: () =>
        act(
          entry,
          () => archiveReferenceEntry(companyId, kind, entry.id),
          `Archived “${entry.name}”.`,
        ),
    });
  }

  const restore = (entry: ReferenceEntry) =>
    act(entry, () => restoreReferenceEntry(companyId, kind, entry.id), `Restored “${entry.name}”.`);

  return (
    <div className="flex flex-col gap-4">
      {canWrite ? (
        <Button
          className="sm:w-auto sm:self-start"
          onClick={() => {
            setNotice(null);
            setDialog({ mode: 'add' });
          }}
        >
          Add {noun.one}
        </Button>
      ) : null}
      {notice !== null ? (
        <FormAlert ref={noticeRef} tone={notice.tone}>
          {notice.text}
        </FormAlert>
      ) : null}

      {entries.state === 'loading' ? (
        <p role="status" className="text-fg-muted">
          Loading {noun.many}…
        </p>
      ) : null}
      {entries.state === 'error' ? (
        <FormAlert tone="error">{CATALOG_MESSAGES.loadFailed}</FormAlert>
      ) : null}
      {entries.state === 'ready' && entries.active.length === 0 ? (
        <p className="rounded-control border border-dashed border-border-strong p-4 text-fg-muted">
          No {noun.many} yet.
          {canWrite ? ` Add one to use it on your items.` : ''}
        </p>
      ) : null}
      {entries.state === 'ready' && entries.active.length > 0 ? (
        <ul aria-label={noun.title} className="flex flex-col gap-2">
          {entries.active.map((entry) => (
            <EntryRow key={entry.id} entry={entry}>
              {canWrite ? (
                <>
                  <Button
                    variant="secondary"
                    className="sm:w-auto"
                    aria-label={`Edit ${entry.name}`}
                    onClick={() => {
                      setNotice(null);
                      setDialog({ mode: 'edit', entry });
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    variant="secondary"
                    className="sm:w-auto"
                    aria-label={`Archive ${entry.name}`}
                    onClick={() => {
                      askArchive(entry);
                    }}
                  >
                    Archive
                  </Button>
                </>
              ) : null}
            </EntryRow>
          ))}
        </ul>
      ) : null}

      {entries.state === 'ready' && entries.archived.length > 0 ? (
        <details className="group flex flex-col gap-2">
          <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 font-semibold text-fg [&::-webkit-details-marker]:hidden">
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              fill="currentColor"
              className="size-5 flex-none group-open:rotate-90"
            >
              <path
                fillRule="evenodd"
                d="M7.2 14.8a.75.75 0 0 1 0-1.06L10.94 10 7.2 6.27a.75.75 0 1 1 1.06-1.06l4.27 4.26a.75.75 0 0 1 0 1.06l-4.27 4.27a.75.75 0 0 1-1.06 0Z"
              />
            </svg>
            Archived ({entries.archived.length})
          </summary>
          <ul aria-label={`Archived ${noun.many}`} className="mt-2 flex flex-col gap-2">
            {entries.archived.map((entry) => (
              <EntryRow key={entry.id} entry={entry} archived>
                {canWrite ? (
                  <Button
                    variant="secondary"
                    className="sm:w-auto"
                    aria-label={`Restore ${entry.name}`}
                    onClick={() => void restore(entry)}
                  >
                    Restore
                  </Button>
                ) : null}
              </EntryRow>
            ))}
          </ul>
        </details>
      ) : null}

      <EntryDialog
        companyId={companyId}
        kind={kind}
        request={dialog}
        onClose={() => {
          setDialog(null);
        }}
        onDone={(text) => {
          setDialog(null);
          setNotice({ tone: 'success', text });
        }}
        onEntitlementChange={onEntitlementChange}
      />
      <ConfirmDialog
        request={confirm}
        onClose={() => {
          setConfirm(null);
        }}
      />
    </div>
  );
}

function EntryRow({
  entry,
  archived = false,
  children,
}: {
  entry: ReferenceEntry;
  archived?: boolean;
  children: React.ReactNode;
}) {
  const line = details(entry);
  return (
    <li
      className={`flex flex-col gap-3 rounded-control border border-border p-4 sm:flex-row sm:items-center ${
        archived ? 'bg-surface-sunken' : 'bg-surface'
      }`}
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="font-semibold break-words text-fg">{entry.name}</span>
        {line !== undefined ? (
          <span className="text-sm break-words whitespace-pre-line text-fg-muted">{line}</span>
        ) : null}
      </div>
      {/* Two actions side by side even on phones, so a row stays short. */}
      <div className={archived ? 'flex flex-col sm:flex-row' : 'grid grid-cols-2 gap-2 sm:flex'}>
        {children}
      </div>
    </li>
  );
}
