'use client';

import { MAX_ACTIVE_CUSTOM_FIELDS, type CompanyId, type FieldWithId } from '@pilotbin/shared';
import { useEffect, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { ConfirmDialog, type ConfirmRequest } from '../../members/components/confirm-dialog';
import { changesEntitlement } from '../../members/member-errors';
import { archiveCustomField, restoreCustomField } from '../api/custom-fields-client';
import { CATALOG_MESSAGES, catalogActionMessage } from '../catalog-errors';
import { fieldSummary } from '../field-form';
import { useCustomFields } from '../queries/use-custom-fields';
import { ArchivedSection, CatalogRow } from './catalog-rows';
import { FieldDialog, type FieldDialogRequest } from './field-dialog';

type Notice = { tone: 'error' | 'success'; text: string };

/**
 * Custom fields (FR-INV-07, D-072, D-074): add, edit and archive active fields; restore archived
 * ones. At most 25 active. Archiving keeps items' values; restoring shows them again.
 */
export function CustomFieldList({
  companyId,
  canWrite,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  canWrite: boolean;
  onEntitlementChange: () => void;
}) {
  const fields = useCustomFields(companyId);
  const [dialog, setDialog] = useState<FieldDialogRequest | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (notice?.tone === 'error') noticeRef.current?.focus();
  }, [notice]);

  async function act({ field }: FieldWithId, action: () => Promise<unknown>, done: string) {
    setNotice(null);
    try {
      await action();
      setNotice({ tone: 'success', text: done });
    } catch (error) {
      if (changesEntitlement(error)) onEntitlementChange();
      setNotice({ tone: 'error', text: catalogActionMessage(error, 'customField', field.label) });
    }
  }

  function askArchive(entry: FieldWithId) {
    const { label } = entry.field;
    setConfirm({
      title: `Archive “${label}”?`,
      body: 'Items keep their values for it, hidden until you restore it. Its name stays reserved.',
      confirmLabel: 'Archive',
      busyLabel: 'Archiving…',
      run: () => act(entry, () => archiveCustomField(companyId, entry.id), `Archived “${label}”.`),
    });
  }

  const active = fields.state === 'ready' ? fields.active.length : 0;
  const full = active >= MAX_ACTIVE_CUSTOM_FIELDS;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-fg-muted">
        Extra details to keep on every item, like a colour or a warranty date. Up to{' '}
        {MAX_ACTIVE_CUSTOM_FIELDS} active fields
        {fields.state === 'ready' ? ` (${String(active)} in use)` : ''}.
      </p>
      {canWrite && !full ? (
        <Button
          variant="attention"
          className="sm:w-auto sm:self-start"
          onClick={() => {
            setNotice(null);
            setDialog({ mode: 'add' });
          }}
        >
          Add custom field
        </Button>
      ) : null}
      {canWrite && full ? (
        <FormAlert tone="info">{`All ${String(MAX_ACTIVE_CUSTOM_FIELDS)} active fields are in use. Archive one to add another.`}</FormAlert>
      ) : null}
      {notice !== null ? (
        <FormAlert ref={noticeRef} tone={notice.tone}>
          {notice.text}
        </FormAlert>
      ) : null}

      {fields.state === 'loading' ? (
        <p role="status" className="text-fg-muted">
          Loading custom fields…
        </p>
      ) : null}
      {fields.state === 'error' ? (
        <FormAlert tone="error">{CATALOG_MESSAGES.loadFailed}</FormAlert>
      ) : null}
      {fields.state === 'ready' && fields.active.length === 0 ? (
        <p className="rounded-control border border-dashed border-border-strong p-4 text-fg-muted">
          No custom fields yet.
        </p>
      ) : null}
      {fields.state === 'ready' && fields.active.length > 0 ? (
        <ul aria-label="Custom fields" className="flex flex-col gap-2">
          {fields.active.map((entry) => (
            <CatalogRow key={entry.id} name={entry.field.label} line={fieldSummary(entry.field)}>
              {canWrite ? (
                <>
                  <Button
                    variant="secondary"
                    className="sm:w-auto"
                    aria-label={`Edit ${entry.field.label}`}
                    onClick={() => {
                      setNotice(null);
                      setDialog({ mode: 'edit', field: entry });
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    variant="secondary"
                    className="sm:w-auto"
                    aria-label={`Archive ${entry.field.label}`}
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

      {fields.state === 'ready' && fields.archived.length > 0 ? (
        <ArchivedSection count={fields.archived.length} listLabel="Archived custom fields">
          {fields.archived.map((entry) => (
            <CatalogRow
              key={entry.id}
              name={entry.field.label}
              line={fieldSummary(entry.field)}
              archived
            >
              {canWrite ? (
                <Button
                  variant="secondary"
                  className="sm:w-auto"
                  aria-label={`Restore ${entry.field.label}`}
                  onClick={() =>
                    void act(
                      entry,
                      () => restoreCustomField(companyId, entry.id),
                      `Restored “${entry.field.label}”.`,
                    )
                  }
                >
                  Restore
                </Button>
              ) : null}
            </CatalogRow>
          ))}
        </ArchivedSection>
      ) : null}

      <FieldDialog
        companyId={companyId}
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
