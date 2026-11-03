'use client';

import type { CompanyId, ReferenceKind } from '@pilotbin/shared';
import { useEffect, useRef, useState } from 'react';

import { FormAlert } from '../../../components/ui/form-alert';
import type { MenuAction } from '../../../components/ui/menu-button';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { AskConfirmSheet, type AskTarget } from '../../confirm/components/ask-confirm-sheet';
import { CONFIRM_MESSAGES } from '../../confirm/confirm-messages';
import { rememberReferenceName } from '../../items/queries/reference-names';
import { ConfirmDialog, type ConfirmRequest } from '../../members/components/confirm-dialog';
import { changesEntitlement } from '../../members/member-errors';
import { archiveReferenceEntry, restoreReferenceEntry } from '../api/catalog-client';
import { CATALOG_MESSAGES, catalogActionMessage, NOUNS } from '../catalog-errors';
import { useReferenceEntries, type ReferenceEntry } from '../queries/use-reference-entries';
import {
  AddButton,
  ArchivedSection,
  CatalogList,
  CatalogRow,
  CountLine,
  RestoreButton,
  RowActions,
} from './catalog-rows';
import { EntryDialog, type EntryDialogRequest } from './entry-dialog';
import { useReadOnlyText } from '../../company/entitlement-context';

type Notice = { tone: 'error' | 'success' | 'info'; text: string };

/** The desktop list's first column (D-157). */
const NAME_HEADING: Record<ReferenceKind, string> = {
  category: 'Category',
  supplier: 'Supplier',
  location: 'Location',
};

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
 *
 * Every row (D-109, D-157): Edit, and a "⋯" menu with Archive; categories and locations add Stock
 * count request (every active item in it, D-093, D-150). In a read-only company the menu holds
 * it, off, with why.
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
  const [asking, setAsking] = useState<AskTarget | null>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const noun = NOUNS[kind];
  const askable = kind === 'category' || kind === 'location';
  const { timeZone } = useCompanyHeader(companyId);
  const readOnly = useReadOnlyText();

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
        <AddButton
          label={`Add ${noun.one}`}
          onClick={() => {
            setNotice(null);
            setDialog({ mode: 'add' });
          }}
        />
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
        <div className="flex flex-col gap-2">
          <CountLine count={entries.active.length} one={noun.one} many={noun.many} />
          <CatalogList kind={kind} label={noun.title} nameHeading={NAME_HEADING[kind]}>
            {entries.active.map((entry) => (
              <CatalogRow key={entry.id} kind={kind} name={entry.name} line={details(entry)}>
                <RowActions
                  name={entry.name}
                  onEdit={
                    canWrite
                      ? () => {
                          setNotice(null);
                          setDialog({ mode: 'edit', entry });
                        }
                      : undefined
                  }
                  menu={rowMenu({
                    askable,
                    canWrite,
                    readOnlyText: readOnly('requests'),
                    onAsk: () => {
                      if (kind === 'supplier') return;
                      setNotice(null);
                      setAsking({ kind, id: entry.id, name: entry.name });
                    },
                    onArchive: () => {
                      askArchive(entry);
                    },
                  })}
                />
              </CatalogRow>
            ))}
          </CatalogList>
        </div>
      ) : null}

      {entries.state === 'ready' && entries.archived.length > 0 ? (
        <ArchivedSection
          count={entries.archived.length}
          title={`Archived ${noun.many}`}
          listLabel={`Archived ${noun.many}`}
        >
          {entries.archived.map((entry) => (
            <CatalogRow key={entry.id} kind={kind} name={entry.name} line={details(entry)} archived>
              {canWrite ? (
                <RestoreButton name={entry.name} onRestore={() => void restore(entry)} />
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
      <AskConfirmSheet
        companyId={companyId}
        target={asking}
        timeZone={timeZone}
        onClose={() => {
          setAsking(null);
        }}
        onDone={(text, tone) => {
          setAsking(null);
          setNotice({ tone, text });
        }}
        onEntitlementChange={onEntitlementChange}
      />
    </div>
  );
}

/**
 * A row's "⋯" menu (D-109, D-157): Stock count request for categories and locations (off, with
 * why, in a read-only company), then Archive when the company can write.
 */
function rowMenu({
  askable,
  canWrite,
  readOnlyText,
  onAsk,
  onArchive,
}: {
  askable: boolean;
  canWrite: boolean;
  readOnlyText: string;
  onAsk: () => void;
  onArchive: () => void;
}): MenuAction[] {
  const actions: MenuAction[] = [];
  if (askable) {
    actions.push(
      canWrite
        ? { label: CONFIRM_MESSAGES.ask, onSelect: onAsk }
        : { label: CONFIRM_MESSAGES.ask, disabledReason: readOnlyText },
    );
  }
  if (canWrite) actions.push({ label: 'Archive', onSelect: onArchive });
  return actions;
}
