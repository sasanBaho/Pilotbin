'use client';

import type { CompanyId, ReferenceKind } from '@pilotbin/shared';
import { useEffect, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { rememberReferenceName } from '../../items/queries/reference-names';
import { ConfirmDialog, type ConfirmRequest } from '../../members/components/confirm-dialog';
import { changesEntitlement } from '../../members/member-errors';
import { archiveReferenceEntry, restoreReferenceEntry } from '../api/catalog-client';
import { CATALOG_MESSAGES, catalogActionMessage, NOUNS } from '../catalog-errors';
import { useReferenceEntries, type ReferenceEntry } from '../queries/use-reference-entries';
import { ArchivedSection, CatalogRow } from './catalog-rows';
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

  async function act(
    entry: ReferenceEntry,
    action: () => Promise<unknown>,
    status: 'active' | 'archived',
    done: string,
  ) {
    setNotice(null);
    try {
      await action();
      // The item screens' copy of the names follows at once, with no read (D-082).
      rememberReferenceName(companyId, kind, entry.id, { name: entry.name, status });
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
          'archived',
          `Archived “${entry.name}”.`,
        ),
    });
  }

  const restore = (entry: ReferenceEntry) =>
    act(
      entry,
      () => restoreReferenceEntry(companyId, kind, entry.id),
      'active',
      `Restored “${entry.name}”.`,
    );

  return (
    <div className="flex flex-col gap-4">
      {canWrite ? (
        <Button
          variant="attention"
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
            <CatalogRow key={entry.id} name={entry.name} line={details(entry)}>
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
            </CatalogRow>
          ))}
        </ul>
      ) : null}

      {entries.state === 'ready' && entries.archived.length > 0 ? (
        <ArchivedSection count={entries.archived.length} listLabel={`Archived ${noun.many}`}>
          {entries.archived.map((entry) => (
            <CatalogRow key={entry.id} name={entry.name} line={details(entry)} archived>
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
            </CatalogRow>
          ))}
        </ArchivedSection>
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
