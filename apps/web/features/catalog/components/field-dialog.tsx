'use client';

import { CUSTOM_FIELD_TYPES, type CompanyId, type FieldWithId } from '@pilotbin/shared';
import { useEffect, useRef, useState, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { SelectField } from '../../../components/ui/select-field';
import { Switch } from '../../../components/ui/switch';
import { TextField } from '../../../components/ui/text-field';
import { newRequestId } from '../../../lib/ids';
import { changesEntitlement } from '../../members/member-errors';
import { createCustomField, updateCustomField } from '../api/custom-fields-client';
import { catalogActionMessage } from '../catalog-errors';
import {
  checkDraft,
  draftFrom,
  hasErrors,
  labelError,
  newOption,
  toChanges,
  toNewField,
  TYPE_LABELS,
  type FieldDraft,
  type FieldErrors,
} from '../field-form';
import { OptionsEditor } from './options-editor';

export type FieldDialogRequest = { mode: 'add' } | { mode: 'edit'; field: FieldWithId };

/**
 * Add or edit a custom field (D-072, D-074). The type is chosen once: editing shows it but can't
 * change it. A choice list edits its options here. An add keeps one requestId for its retries.
 */
export function FieldDialog({
  companyId,
  request,
  onClose,
  onDone,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  request: FieldDialogRequest | null;
  onClose: () => void;
  onDone: (message: string) => void;
  onEntitlementChange: () => void;
}) {
  const title =
    request?.mode === 'edit' ? `Edit ${request.field.field.label}` : 'Add a custom field';
  return (
    <Dialog open={request !== null} title={title} onCancel={onClose}>
      {request !== null ? (
        <FieldForm
          key={request.mode === 'edit' ? request.field.id : 'add'}
          companyId={companyId}
          request={request}
          onClose={onClose}
          onDone={onDone}
          onEntitlementChange={onEntitlementChange}
        />
      ) : null}
    </Dialog>
  );
}

function FieldForm({
  companyId,
  request,
  onClose,
  onDone,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  request: FieldDialogRequest;
  onClose: () => void;
  onDone: (message: string) => void;
  onEntitlementChange: () => void;
}) {
  const editing = request.mode === 'edit' ? request.field : undefined;
  const [draft, setDraft] = useState<FieldDraft>(() => draftFrom(editing?.field));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestId] = useState(() => newRequestId());
  const formRef = useRef<HTMLFormElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (failure !== null) alertRef.current?.focus();
  }, [failure]);

  const edit = (patch: Partial<FieldDraft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    if (hasErrors(errors)) setErrors(checkDraft(next));
  };

  async function submit() {
    if (busy) return;
    const found = checkDraft(draft);
    setErrors(found);
    if (hasErrors(found)) {
      setTimeout(() => {
        formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      });
      return;
    }
    const label = draft.label.trim();
    setBusy(true);
    setFailure(null);
    try {
      if (editing === undefined) {
        await createCustomField(companyId, requestId, toNewField(draft));
        onDone(`Added “${label}”.`);
      } else {
        const changes = toChanges(editing, draft);
        if (changes !== null) {
          await updateCustomField(companyId, editing.id, editing.field.version, changes);
        }
        onDone(changes === null ? 'No changes to save.' : `Saved “${label}”.`);
      }
    } catch (error) {
      if (changesEntitlement(error)) onEntitlementChange();
      setFailure(catalogActionMessage(error, 'customField', label));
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
        <legend className="sr-only">Custom field details</legend>
        <TextField
          label="Name"
          value={draft.label}
          error={errors.label}
          required
          aria-required
          autoComplete="off"
          onChange={(event) => {
            edit({ label: event.target.value });
          }}
          onBlur={(event) => {
            if (event.relatedTarget instanceof HTMLButtonElement) return;
            setErrors((current) => ({ ...current, label: labelError(draft.label) }));
          }}
        />
        <SelectField
          label="Type"
          value={draft.type}
          disabled={editing !== undefined}
          {...(editing !== undefined
            ? { hint: "A field's type can't be changed after it's added." }
            : {})}
          onChange={(event) => {
            const type = event.target.value as FieldDraft['type'];
            edit({
              type,
              options:
                type === 'select' && draft.options.length === 0 ? [newOption()] : draft.options,
            });
          }}
        >
          {CUSTOM_FIELD_TYPES.map((type) => (
            <option key={type} value={type}>
              {TYPE_LABELS[type]}
            </option>
          ))}
        </SelectField>
        <Switch
          label="On all items"
          description={
            draft.appliesTo === 'all'
              ? 'Every item shows this field, filled in or not.'
              : 'Only items that have a value show it. Add it to an item from that item’s form.'
          }
          checked={draft.appliesTo === 'all'}
          onChange={(all) => {
            // Required only on all items (D-115).
            edit(all ? { appliesTo: 'all' } : { appliesTo: 'some', required: false });
          }}
        />
        <Switch
          label="Required for new items"
          description={
            draft.appliesTo === 'all'
              ? "Items added from now on must fill it in, and a value once filled in can't be removed. Items without one can still be edited."
              : 'Only a field on all items can be required.'
          }
          checked={draft.appliesTo === 'all' && draft.required}
          disabled={draft.appliesTo !== 'all'}
          onChange={(required) => {
            edit({ required });
          }}
        />
        {draft.type === 'select' ? (
          <OptionsEditor
            options={draft.options}
            errors={errors.options}
            listError={errors.optionList}
            onChange={(options) => {
              edit({ options });
            }}
          />
        ) : null}
      </fieldset>
      <Button type="submit" busy={busy}>
        {busy ? 'Saving…' : editing === undefined ? 'Add field' : 'Save'}
      </Button>
      <Button variant="secondary" disabled={busy} onClick={onClose}>
        Cancel
      </Button>
    </form>
  );
}
