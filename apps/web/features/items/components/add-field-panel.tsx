'use client';

import {
  CUSTOM_FIELD_TYPES,
  type CompanyId,
  type CustomFieldType,
  type FieldWithId,
} from '@pilotbin/shared';
import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { SelectField } from '../../../components/ui/select-field';
import { TextField } from '../../../components/ui/text-field';
import { newRequestId } from '../../../lib/ids';
import { createCustomField } from '../../catalog/api/custom-fields-client';
import { catalogActionMessage } from '../../catalog/catalog-errors';
import { OptionsEditor } from '../../catalog/components/options-editor';
import {
  EMPLOYEE_SWITCH_MESSAGES,
  turnedOffMeanwhile,
  useLatest,
} from '../../company/employee-access';
import { changesEntitlement } from '../../members/member-errors';
import {
  checkDraft,
  hasErrors,
  newOption,
  toNewField,
  TYPE_LABELS,
  type FieldDraft,
  type FieldErrors,
} from '../../catalog/field-form';

export const ADD_FIELD_MESSAGES = {
  title: 'Add custom field',
  /** Only existing fields (D-135: this employee's company turned off adding custom fields). */
  titleExisting: 'Use an existing field',
  useExisting: 'Use an existing field',
  createNew: 'Create a new field',
  noneToUse: 'Every field that only some items have is already on this item.',
  companyWide:
    'Creating a field adds it to your company’s custom fields right away, even if you don’t save this item.',
  allItems: 'Add this custom field to all items',
  allItemsHint: 'Ticked, every item shows it. Unticked, only items with a value for it do.',
  /** Managers only (manage_catalog), as Catalog's switch (D-074, D-181). */
  required: 'Required for new items',
  requiredHint: 'New items can’t be saved without a value. Existing items aren’t changed.',
  /** Under "all items" while Required is ticked: why it's on and can't be turned off. */
  allItemsLocked: 'A required field is on all items, so this stays ticked.',
  readFailed: 'The field was created, but couldn’t be shown here. Reload the page to fill it in.',
} as const;

type Mode = 'existing' | 'new';

const blankDraft = (): FieldDraft => ({
  label: '',
  type: 'text',
  required: false,
  options: [],
  appliesTo: 'some',
});

/**
 * "Add custom field" on Add and Edit item (D-115), managers only. Two choices: use an active field
 * that only some items have and this item doesn't show yet, or create a new one (a label, a type,
 * a select field's options, "Required for new items" for managers (D-181), which turns on and
 * locks "Add this custom field to all items", otherwise unticked). Creating goes
 * through the manager-only `createCustomField` (its name and cap checks), with one request ID per
 * opened panel, so a double tap or a retry makes one field. It says plainly that creating is a
 * company-wide change made at once. Either way the field appears in the form for its value.
 */
export function AddFieldPanel({
  open,
  companyId,
  addable,
  onUse,
  onCreated,
  onClose,
  onEntitlementChange,
  canCreate = true,
  canRequire = false,
}: {
  open: boolean;
  companyId: CompanyId;
  /** Active "some" fields not on this form (`addableFields`). */
  addable: readonly FieldWithId[];
  onUse: (id: string) => void;
  /** Reads the new field into the form; null if it couldn't. */
  onCreated: (id: string) => Promise<FieldWithId | null>;
  onClose: () => void;
  onEntitlementChange?: () => void;
  /**
   * Creating a field (D-135): managers, and employees while "Add custom fields" is on, live.
   * Off, the panel only offers the existing fields; a create refused because it was turned off
   * meanwhile says so.
   */
  canCreate?: boolean;
  /**
   * "Required for new items" (D-181): managers only, the Catalog page's permission
   * (manage_catalog); the server refuses `required` from anyone else (D-135).
   */
  canRequire?: boolean;
}) {
  const id = useId();
  const [mode, setMode] = useState<Mode>('existing');
  const [draft, setDraft] = useState<FieldDraft>(blankDraft);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const requestId = useRef(newRequestId());
  const inFlight = useRef(false);
  const alertRef = useRef<HTMLDivElement>(null);
  const allowedToCreate = useLatest(canCreate);
  /** Fixed when the panel opens: an open panel stays as it was until Save (D-135 §8.2). */
  const [creatable, setCreatable] = useState(canCreate);

  // A new panel: fresh fields, a fresh request ID; on "use existing" when there is one to use.
  const [openedAt, setOpenedAt] = useState(false);
  if (open !== openedAt) {
    setOpenedAt(open);
    if (open) {
      setCreatable(canCreate);
      setMode(addable.length > 0 || !canCreate ? 'existing' : 'new');
      setDraft(blankDraft());
      setErrors({});
      setFailure(null);
    }
  }
  useEffect(() => {
    if (open) requestId.current = newRequestId();
  }, [open]);
  useEffect(() => {
    if (failure !== null) alertRef.current?.focus();
  }, [failure]);

  /** Required (managers) keeps "all items" on and locked (D-115, D-181). */
  const locked = canRequire && draft.required;

  const edit = (patch: Partial<FieldDraft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    if (hasErrors(errors)) setErrors(checkDraft(next));
  };

  async function create(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return; // a double tap creates one field
    const found = checkDraft(draft);
    setErrors(found);
    if (hasErrors(found)) return;
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    const label = draft.label.trim();
    try {
      const result = await createCustomField(companyId, requestId.current, toNewField(draft));
      const entry = await onCreated(result.id);
      if (entry === null) {
        setFailure(ADD_FIELD_MESSAGES.readFailed);
        return;
      }
      onUse(entry.id);
      onClose();
    } catch (error) {
      if (changesEntitlement(error)) onEntitlementChange?.();
      setFailure(
        turnedOffMeanwhile(error, allowedToCreate.current)
          ? EMPLOYEE_SWITCH_MESSAGES.justTurnedOff
          : catalogActionMessage(error, 'customField', label),
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      title={creatable ? ADD_FIELD_MESSAGES.title : ADD_FIELD_MESSAGES.titleExisting}
      placement="sheet"
      onCancel={onClose}
    >
      {/* Off (D-135): no choice to make, only the existing fields. */}
      {creatable ? (
        <fieldset className="flex flex-col gap-1">
          <legend className="sr-only">How to add it</legend>
          {(['existing', 'new'] as const).map((value) => (
            <label
              key={value}
              className="flex min-h-11 cursor-pointer items-center gap-3 rounded-control px-1 text-fg"
            >
              <input
                type="radio"
                name={`${id}-mode`}
                value={value}
                checked={mode === value}
                onChange={() => {
                  setMode(value);
                  setFailure(null);
                }}
                className="size-5 accent-primary"
              />
              {value === 'existing' ? ADD_FIELD_MESSAGES.useExisting : ADD_FIELD_MESSAGES.createNew}
            </label>
          ))}
        </fieldset>
      ) : null}

      {mode === 'existing' || !creatable ? (
        addable.length === 0 ? (
          <p className="text-fg-muted">{ADD_FIELD_MESSAGES.noneToUse}</p>
        ) : (
          <ul aria-label="Fields to add" className="flex flex-col gap-2">
            {addable.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  onClick={() => {
                    onUse(entry.id);
                    onClose();
                  }}
                  className="flex min-h-12 w-full items-center justify-between gap-3 rounded-control border border-border bg-surface px-4 py-2 text-left hover:bg-surface-sunken"
                >
                  <span className="font-semibold break-words text-fg">{entry.field.label}</span>
                  <span className="shrink-0 text-sm text-fg-muted">
                    {TYPE_LABELS[entry.field.type]}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )
      ) : (
        <form noValidate className="flex flex-col gap-4" onSubmit={(event) => void create(event)}>
          <FormAlert tone="info">{ADD_FIELD_MESSAGES.companyWide}</FormAlert>
          {failure !== null ? (
            <FormAlert ref={alertRef} tone="error">
              {failure}
            </FormAlert>
          ) : null}
          <TextField
            label="Name"
            value={draft.label}
            error={errors.label}
            maxLength={40}
            autoComplete="off"
            onChange={(event) => {
              edit({ label: event.target.value });
            }}
          />
          <SelectField
            label="Type"
            value={draft.type}
            onChange={(event) => {
              const type = event.target.value as CustomFieldType;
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
          {canRequire ? (
            <label className="flex min-h-11 cursor-pointer items-start gap-3">
              <span className="grid size-11 shrink-0 place-items-center">
                <input
                  type="checkbox"
                  checked={draft.required}
                  aria-labelledby={`${id}-required-label`}
                  aria-describedby={`${id}-required-hint`}
                  onChange={(event) => {
                    // Required only on all items (D-115): ticking it turns "all items" on.
                    const required = event.target.checked;
                    edit(required ? { required, appliesTo: 'all' } : { required });
                  }}
                  className="size-5 accent-primary"
                />
              </span>
              <span className="flex flex-col pt-2.5">
                <span id={`${id}-required-label`} className="font-medium text-fg">
                  {ADD_FIELD_MESSAGES.required}
                </span>
                <span id={`${id}-required-hint`} className="text-sm text-fg-muted">
                  {ADD_FIELD_MESSAGES.requiredHint}
                </span>
              </span>
            </label>
          ) : null}
          <label
            className={`flex min-h-11 items-start gap-3 ${locked ? 'cursor-not-allowed' : 'cursor-pointer'}`}
          >
            <span className="grid size-11 shrink-0 place-items-center">
              <input
                type="checkbox"
                checked={draft.appliesTo === 'all'}
                disabled={locked}
                aria-labelledby={`${id}-all-label`}
                aria-describedby={`${id}-all-hint`}
                onChange={(event) => {
                  edit({ appliesTo: event.target.checked ? 'all' : 'some' });
                }}
                className="size-5 accent-primary"
              />
            </span>
            <span className="flex flex-col pt-2.5">
              <span id={`${id}-all-label`} className="font-medium text-fg">
                {ADD_FIELD_MESSAGES.allItems}
              </span>
              <span id={`${id}-all-hint`} className="text-sm text-fg-muted">
                {locked ? ADD_FIELD_MESSAGES.allItemsLocked : ADD_FIELD_MESSAGES.allItemsHint}
              </span>
            </span>
          </label>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" className="sm:w-auto" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="sm:w-auto" busy={busy}>
              {busy ? 'Creating…' : 'Create field'}
            </Button>
          </div>
        </form>
      )}
      {mode === 'existing' ? (
        <Button variant="secondary" className="sm:w-auto sm:self-end" onClick={onClose}>
          Cancel
        </Button>
      ) : null}
    </Dialog>
  );
}
