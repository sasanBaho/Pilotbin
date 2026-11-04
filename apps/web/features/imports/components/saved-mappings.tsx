'use client';

import { IMPORT_TEMPLATE_NAME_MAX, type CompanyId, type ImportMapping } from '@pilotbin/shared';
import { useRef, useState, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { SelectField } from '../../../components/ui/select-field';
import { TextField } from '../../../components/ui/text-field';
import { newRequestId } from '../../../lib/ids';
import { deleteImportTemplate, saveImportTemplate } from '../api/imports-client';
import { mappingRecord } from '../import-draft';
import { importMessage } from '../import-messages';
import { IMPORT_TEXT } from '../import-text';
import type { SavedMapping } from '../queries/import-reads';

/**
 * Saved mappings on the Columns step (D-159 §5.3, D-144): a picker that applies one, and "Save
 * this mapping", whose sheet saves under a name and lists the saved ones with Delete. At most 20,
 * names unique ignoring case (the server says so); a mapping never holds a quantity mode.
 */
export function SavedMappings({
  companyId,
  saved,
  appliedId,
  mapping,
  headerSignature,
  matchKey,
  canWrite,
  onApply,
  onChanged,
}: {
  companyId: CompanyId;
  saved: readonly SavedMapping[];
  appliedId: string | undefined;
  mapping: ImportMapping;
  headerSignature: string;
  matchKey: 'sku' | 'name';
  canWrite: boolean;
  onApply: (saved: SavedMapping) => void;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const applied = saved.find((s) => s.id === appliedId);
  return (
    <div className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4 sm:flex-row sm:items-end">
      <div className="min-w-0 flex-1">
        <SelectField
          label={IMPORT_TEXT.columns.saved}
          value={appliedId ?? ''}
          {...(applied === undefined
            ? {}
            : { hint: IMPORT_TEXT.columns.usingSaved(applied.template.name) })}
          onChange={(event) => {
            const chosen = saved.find((s) => s.id === event.target.value);
            if (chosen !== undefined) onApply(chosen);
          }}
        >
          <option value="">{IMPORT_TEXT.columns.noneSaved}</option>
          {saved.map((s) => (
            <option key={s.id} value={s.id}>
              {s.template.name}
            </option>
          ))}
        </SelectField>
      </div>
      <Button
        variant="secondary"
        className="sm:w-auto"
        disabled={!canWrite}
        onClick={() => {
          setOpen(true);
        }}
      >
        {IMPORT_TEXT.columns.save}
      </Button>
      <SaveMappingSheet
        open={open}
        companyId={companyId}
        saved={saved}
        mapping={mapping}
        headerSignature={headerSignature}
        matchKey={matchKey}
        onClose={() => {
          setOpen(false);
        }}
        onChanged={onChanged}
      />
    </div>
  );
}

function SaveMappingSheet({
  open,
  companyId,
  saved,
  mapping,
  headerSignature,
  matchKey,
  onClose,
  onChanged,
}: {
  open: boolean;
  companyId: CompanyId;
  saved: readonly SavedMapping[];
  mapping: ImportMapping;
  headerSignature: string;
  matchKey: 'sku' | 'name';
  onClose: () => void;
  onChanged: () => void;
}) {
  const requestId = useRef(newRequestId());
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  const done = (text: string) => {
    requestId.current = newRequestId();
    setBusy(null);
    setNotice({ tone: 'success', text });
    onChanged();
  };
  const fail = (failure: unknown) => {
    setBusy(null);
    setNotice({ tone: 'error', text: importMessage(failure) });
  };
  const save = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed === '') return;
    setBusy('save');
    setNotice(null);
    saveImportTemplate({
      companyId,
      requestId: requestId.current,
      name: trimmed,
      mapping: mappingRecord(mapping),
      headerSignature,
      matchKey,
    }).then(() => {
      setName('');
      done(IMPORT_TEXT.columns.savedNotice(trimmed));
    }, fail);
  };
  const remove = (id: string) => {
    setBusy(id);
    setNotice(null);
    deleteImportTemplate(companyId, requestId.current, id).then(() => {
      setConfirming(null);
      done(IMPORT_TEXT.columns.deletedNotice);
    }, fail);
  };

  return (
    <Dialog open={open} title={IMPORT_TEXT.columns.saveTitle} onCancel={onClose} placement="sheet">
      <div className="flex flex-col gap-4">
        <form onSubmit={save} className="flex flex-col gap-3">
          <TextField
            label={IMPORT_TEXT.columns.name}
            hint={IMPORT_TEXT.columns.nameHint}
            value={name}
            maxLength={IMPORT_TEMPLATE_NAME_MAX}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
          <Button type="submit" variant="primary" busy={busy === 'save'} disabled={busy !== null}>
            {IMPORT_TEXT.columns.saveAction}
          </Button>
        </form>
        {notice === null ? null : <FormAlert tone={notice.tone}>{notice.text}</FormAlert>}
        {saved.length === 0 ? null : (
          <ul className="divide-y divide-border rounded-card border border-border">
            {saved.map((s) => (
              <li
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-2"
              >
                <span className="min-w-0 truncate font-semibold text-fg">{s.template.name}</span>
                {confirming === s.id ? (
                  <Button
                    variant="primary"
                    className="w-auto"
                    busy={busy === s.id}
                    aria-label={IMPORT_TEXT.columns.deleteConfirm(s.template.name)}
                    onClick={() => {
                      remove(s.id);
                    }}
                  >
                    Delete
                  </Button>
                ) : (
                  <Button
                    variant="link"
                    className="w-auto"
                    disabled={busy !== null}
                    onClick={() => {
                      setConfirming(s.id);
                    }}
                  >
                    {IMPORT_TEXT.columns.delete(s.template.name)}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        <Button variant="secondary" onClick={onClose}>
          {IMPORT_TEXT.columns.close}
        </Button>
      </div>
    </Dialog>
  );
}
