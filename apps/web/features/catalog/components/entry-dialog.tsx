'use client';

import type { CompanyId, ReferenceKind } from '@pilotbin/shared';
import { useEffect, useRef, useState, type FocusEvent, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { TextArea } from '../../../components/ui/text-area';
import { TextField } from '../../../components/ui/text-field';
import { newRequestId } from '../../../lib/ids';
import { changesEntitlement } from '../../members/member-errors';
import { rememberReferenceName } from '../../items/queries/reference-names';
import { createReferenceEntry, updateReferenceEntry } from '../api/catalog-client';
import { catalogActionMessage, NOUNS } from '../catalog-errors';
import {
  draftFrom,
  FIELD_LABELS,
  fieldError,
  fieldsOf,
  parseDraft,
  toChanges,
  toNewEntry,
  type EntryDraft,
  type EntryErrors,
  type EntryField,
} from '../entry-form';
import type { ReferenceEntry } from '../queries/use-reference-entries';

/** The entry an add created. */
export interface AddedEntry {
  id: string;
  name: string;
}

/** What the dialog is for: adding one, or editing `entry`. */
export type EntryDialogRequest = { mode: 'add' } | { mode: 'edit'; entry: ReferenceEntry };

const INPUT_PROPS: Partial<Record<EntryField, Record<string, string>>> = {
  name: { autoComplete: 'off' },
  contactName: { autoComplete: 'off' },
  email: { type: 'email', inputMode: 'email', autoComplete: 'off' },
  phone: { type: 'tel', inputMode: 'tel', autoComplete: 'off' },
};

/**
 * Add or edit a category, supplier or location (D-073). Fields are checked when focus leaves
 * them and again on save, with the shared schemas. An add keeps one requestId for its retries,
 * so a second tap or a retry after a lost reply can't add a second entry. An add also hands back
 * the new entry (`added`), so the item form's "New supplier…" can select it (D-152).
 */
export function EntryDialog({
  companyId,
  kind,
  request,
  onClose,
  onDone,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  kind: ReferenceKind;
  request: EntryDialogRequest | null;
  onClose: () => void;
  onDone: (message: string, added?: AddedEntry) => void;
  onEntitlementChange: () => void;
}) {
  const noun = NOUNS[kind].one;
  const title = request?.mode === 'edit' ? `Edit ${request.entry.name}` : `Add a ${noun}`;
  return (
    <Dialog open={request !== null} title={title} onCancel={onClose}>
      {request !== null ? (
        <EntryForm
          key={request.mode === 'edit' ? request.entry.id : 'add'}
          companyId={companyId}
          kind={kind}
          request={request}
          onClose={onClose}
          onDone={onDone}
          onEntitlementChange={onEntitlementChange}
        />
      ) : null}
    </Dialog>
  );
}

function EntryForm({
  companyId,
  kind,
  request,
  onClose,
  onDone,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  kind: ReferenceKind;
  request: EntryDialogRequest;
  onClose: () => void;
  onDone: (message: string, added?: AddedEntry) => void;
  onEntitlementChange: () => void;
}) {
  const editing = request.mode === 'edit' ? request.entry : undefined;
  const [draft, setDraft] = useState<EntryDraft>(() => draftFrom(editing));
  const [errors, setErrors] = useState<EntryErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestId] = useState(() => newRequestId());
  const formRef = useRef<HTMLFormElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (failure !== null) alertRef.current?.focus();
  }, [failure]);

  async function submit() {
    if (busy) return;
    const parsed = parseDraft(kind, draft);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      // After the errors render: focus the first invalid field.
      setTimeout(() => {
        formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      });
      return;
    }
    const name = parsed.values.name ?? '';
    setBusy(true);
    setFailure(null);
    try {
      if (editing === undefined) {
        const { id } = await createReferenceEntry(
          companyId,
          requestId,
          toNewEntry(kind, parsed.values),
        );
        // The item screens' copy of the names takes it at once, with no read (D-082).
        rememberReferenceName(companyId, kind, id, { name, status: 'active' });
        onDone(`Added “${name}”.`, { id, name });
      } else {
        const changes = toChanges(kind, editing, parsed.values);
        if (changes !== null) {
          await updateReferenceEntry(companyId, kind, editing.id, editing.version, changes);
          rememberReferenceName(companyId, kind, editing.id, { name, status: editing.status });
        }
        onDone(changes === null ? 'No changes to save.' : `Saved “${name}”.`);
      }
    } catch (error) {
      if (changesEntitlement(error)) onEntitlementChange();
      setFailure(catalogActionMessage(error, kind, name));
      setBusy(false);
    }
  }

  return (
    <form
      ref={formRef}
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event: SyntheticEvent<HTMLFormElement>) => {
        event.preventDefault();
        void submit();
      }}
    >
      {failure !== null ? (
        <FormAlert ref={alertRef} tone="error">
          {failure}
        </FormAlert>
      ) : null}
      <fieldset disabled={busy} className="flex flex-col gap-4">
        <legend className="sr-only">{NOUNS[kind].one} details</legend>
        {fieldsOf(kind).map((field) => {
          const common = {
            label: field === 'name' ? FIELD_LABELS.name : `${FIELD_LABELS[field]} (optional)`,
            value: draft[field],
            error: errors[field],
            onChange: (event: { target: { value: string } }) => {
              const { value } = event.target;
              setDraft((current) => ({ ...current, [field]: value }));
              if (errors[field] !== undefined) {
                setErrors((current) => ({ ...current, [field]: fieldError(field, value) }));
              }
            },
            // Not when focus moves to a button: the error would push it down mid-click.
            onBlur: (event: FocusEvent) => {
              if (event.relatedTarget instanceof HTMLButtonElement) return;
              setErrors((current) => ({ ...current, [field]: fieldError(field, draft[field]) }));
            },
          };
          return field === 'notes' ? (
            <TextArea key={field} {...common} />
          ) : (
            <TextField
              key={field}
              {...common}
              {...INPUT_PROPS[field]}
              {...(field === 'name' ? { required: true, 'aria-required': true } : {})}
            />
          );
        })}
      </fieldset>
      <Button type="submit" busy={busy}>
        {busy ? 'Saving…' : editing === undefined ? `Add ${NOUNS[kind].one}` : 'Save'}
      </Button>
      <Button variant="secondary" disabled={busy} onClick={onClose}>
        Cancel
      </Button>
    </form>
  );
}
