'use client';

import {
  addableFields,
  CURRENCY_NAMES,
  currencySymbol,
  formFields,
  type CompanyId,
  type Currency,
  type FieldWithId,
  type Unit,
} from '@pilotbin/shared';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { SelectField } from '../../../components/ui/select-field';
import { TextArea } from '../../../components/ui/text-area';
import { TextField } from '../../../components/ui/text-field';
import {
  customKey,
  REMOVABLE_FIXED,
  unitLabelOf,
  type ItemDraft,
  type ItemErrors,
} from '../item-form';
import type { ReferenceNames } from '../queries/reference-names';
import { ADD_FIELD_MESSAGES, AddFieldPanel } from './add-field-panel';
import { CategoryPicker } from './category-picker';
import { CustomFieldInput } from './custom-field-input';
import { AddFieldMenu, RemoveFieldButton } from './removable-fields';
import { UnitPicker } from './unit-picker';

export const ITEM_FORM_TEXT = {
  photoHint: 'A clear photo helps everyone find it on the shelf.',
  enough: 'Name and unit are all you need to add it.',
  /** Under the unit on an employee's Edit (D-135 §3). */
  unitLocked: 'Only managers change the unit.',
  minimumNote:
    'At or below the minimum, the item shows as low stock. Leave it empty not to track it.',
} as const;

/** Under Unit cost (D-136 §5). */
export const unitCostHint = (unit: string) =>
  `What you pay for one ${unit}. Only managers can see it unless you let employees.`;

/** A section of the form (D-130): its heading above a white card, as on Home. */
export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="flex flex-col">
      <legend className="float-left mb-3 w-full text-lg font-extrabold tracking-tight text-fg">
        {title}
      </legend>
      <div className="flex flex-col gap-4 rounded-card border border-border bg-surface p-4 shadow-sm sm:p-5">
        {children}
      </div>
    </fieldset>
  );
}

const filled = (custom: Record<string, string> | undefined) =>
  Object.entries(custom ?? {}).flatMap(([id, text]) => (text.trim() === '' ? [] : [id]));

/**
 * The item form for create and edit (D-080). Errors sit under their fields; a refused save shows
 * one message at the top and takes focus. The minimum is for managers, and employees with "Set
 * the minimum" (D-077, D-135; "Reorder up to" left every screen, D-136); the starting quantity only when creating (afterwards stock changes by movements).
 *
 * Custom fields sit under the description (D-115): every field on all items, plus a field that only
 * some items have once the item has a value for it or a member adds it here. A field stays while
 * its value is cleared. "Add custom field" (`addField`) is for every member since D-131.
 *
 * D-119: no "(optional)" anywhere on the form; the red asterisk is the only marker, on Name and a
 * required custom field (when creating). Starting quantity is required but starts at 0, so it is
 * left unmarked (owner). On Add item (`removable`), Order link, SKU, Description and the custom
 * fields that aren't required have a × that takes them off, and "Add field" lists those taken
 * off; Edit keeps every field. Decimals (`showPrecision`) is left off a new item, which takes its
 * unit's precision; Edit and Duplicate keep it. The photo (Add item) comes first.
 *
 * D-130: the name (and on Add item the photo) in a dark card, as the item page's; then Stock,
 * Where it belongs, and More details (SKU, order link, description, custom fields). Cancel and
 * the save button are pinned at the bottom.
 */
export function ItemForm({
  companyId,
  creating,
  units,
  fields,
  names,
  draft,
  previous,
  errors,
  canSetLevels,
  busy,
  failure,
  submitLabel,
  cancelHref,
  photo,
  addField,
  removable,
  showPrecision = true,
  cost,
  unitLocked = false,
  onEdit,
  onSubmit,
}: {
  companyId: CompanyId;
  creating: boolean;
  units: readonly Unit[];
  fields: readonly FieldWithId[];
  names: ReferenceNames | null;
  draft: ItemDraft;
  previous?: ItemDraft;
  errors: ItemErrors;
  canSetLevels: boolean;
  busy: boolean;
  failure: string | null;
  submitLabel: string;
  cancelHref: string;
  /** Add item only: the optional photo, attached after the item is saved (D-094). */
  photo?: ReactNode;
  /**
   * The field panel (D-115): reads a field just created from the form into it. `canCreate`
   * (D-135): creating a field, for managers and employees while "Add custom fields" is on; off, the
   * button says "Use an existing field" and offers only those, and shows only when there are any.
   * (The separate "Add field" menu, for optional fields taken off Add item, is unchanged.)
   */
  addField?:
    | {
        read: (id: string) => Promise<FieldWithId | null>;
        onEntitlementChange: () => void;
        /** null: not known yet for an employee (D-138), so no field button at all. */
        canCreate: boolean | null;
      }
    | undefined;
  /** Add item only (D-119): the hidden fields, and taking one off or putting it back. */
  removable?: {
    hidden: ReadonlySet<string>;
    onRemove: (key: string) => void;
    onRestore: (key: string) => void;
  };
  /** Decimals: Edit and Duplicate; not a new item (D-119). */
  showPrecision?: boolean;
  /**
   * Unit cost (D-136), managers only: the company's currency for the field's symbol. Missing: no
   * field (an employee, or the currency not loaded yet).
   */
  cost?: { currency: Currency } | undefined;
  /**
   * An employee's Edit (D-135 §3): the unit and decimals are shown, not offered; only managers
   * change them (FR-INV-09).
   */
  unitLocked?: boolean;
  onEdit: (patch: Partial<ItemDraft>) => void;
  onSubmit: () => void;
}) {
  const levelsNoteId = useId();
  const costCurrencyId = useId();
  /** The unit, shown inside the quantity fields (empty until one is chosen). */
  const unitLabel = unitLabelOf(draft.unit) || undefined;
  const alertRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (failure !== null) alertRef.current?.focus();
  }, [failure]);
  /** Fields put on this form by a manager, or edited here: they stay while emptied. */
  const [added, setAdded] = useState<ReadonlySet<string>>(() => new Set());
  const [panelOpen, setPanelOpen] = useState(false);
  /** The field just added: its input takes focus once the panel has closed. */
  const [focusOn, setFocusOn] = useState<string | null>(null);
  // After the dialog's own effect has handed focus back to the button (child effects run first).
  useEffect(() => {
    if (panelOpen || focusOn === null) return;
    document
      .querySelector<HTMLElement>(
        `[data-custom-field="${focusOn}"] input, [data-custom-field="${focusOn}"] select`,
      )
      ?.focus();
    setFocusOn(null);
  }, [panelOpen, focusOn]);
  const listed = formFields(
    fields,
    new Set([...filled(previous?.custom), ...filled(draft.custom), ...added]),
  );
  const hidden = removable?.hidden ?? new Set<string>();
  const shown = listed.filter((entry) => !hidden.has(customKey(entry.id)));
  const addRef = useRef<HTMLButtonElement>(null);
  /** After a ×: focus moves to "Add field"; after putting one back: to that field. */
  const [focusAfter, setFocusAfter] = useState<string | null>(null);
  useEffect(() => {
    if (focusAfter === null) return;
    if (focusAfter === 'add') addRef.current?.focus();
    else
      document
        .querySelector<HTMLElement>(
          `[data-field="${focusAfter}"] input, [data-field="${focusAfter}"] textarea, [data-field="${focusAfter}"] select`,
        )
        ?.focus();
    setFocusAfter(null);
  }, [focusAfter]);
  const aside = (key: string, label: string, patch: Partial<ItemDraft>) =>
    removable === undefined ? undefined : (
      <RemoveFieldButton
        label={label}
        onRemove={() => {
          onEdit(patch);
          removable.onRemove(key);
          setFocusAfter('add');
        }}
      />
    );
  const removedList = [
    ...REMOVABLE_FIXED.filter(([key]) => hidden.has(key)).map(([key, label]) => ({ key, label })),
    ...listed
      .filter((entry) => hidden.has(customKey(entry.id)))
      .map((entry) => ({ key: customKey(entry.id), label: entry.field.label })),
  ];
  const keep = (id: string) => {
    setAdded((current) => (current.has(id) ? current : new Set([...current, id])));
  };
  const text = (
    field: 'name' | 'orderLink' | 'sku' | 'description' | 'quantity' | 'minQuantity' | 'unitCost',
  ) => ({
    value: draft[field],
    error: errors[field],
    onChange: (event: { target: { value: string } }) => {
      onEdit({ [field]: event.target.value });
    },
  });
  const pick = (
    kind: 'supplier' | 'location',
    field: 'supplierId' | 'locationId',
    label: string,
  ) => {
    const entries = Object.entries(names?.[kind] ?? {})
      .filter(([id, entry]) => entry.status === 'active' || id === draft[field])
      .sort(([, a], [, b]) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return (
      <SelectField
        label={label}
        value={draft[field]}
        disabled={names === null}
        onChange={(event) => {
          onEdit({ [field]: event.target.value });
        }}
      >
        <option value="">{`No ${label.toLowerCase()}`}</option>
        {entries.map(([id, entry]) => (
          <option key={id} value={id}>
            {entry.name}
            {entry.status === 'archived' ? ' (archived)' : ''}
          </option>
        ))}
      </SelectField>
    );
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(event: SyntheticEvent<HTMLFormElement>) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {failure !== null ? (
        <FormAlert ref={alertRef} tone="error">
          {failure}
        </FormAlert>
      ) : null}
      {/* D-130: the item's top, as the dark item card it becomes: the photo (Add item, first,
          D-119) beside the name. */}
      <fieldset
        data-item-card=""
        className="flex flex-col gap-4 rounded-card bg-hero p-[18px] text-on-hero shadow-md lg:p-6"
      >
        <legend className="sr-only">Item</legend>
        <div className="flex items-center gap-4 lg:gap-6">
          {photo === undefined ? null : <div className="flex-none">{photo}</div>}
          <div className="min-w-0 flex-1">
            <TextField
              label="Name"
              tone="hero"
              requiredMark
              maxLength={120}
              autoComplete="off"
              {...text('name')}
            />
          </div>
        </div>
        {photo === undefined ? null : (
          <p className="border-t border-hero-line pt-3.5 text-sm text-on-hero-muted">
            {ITEM_FORM_TEXT.photoHint}
          </p>
        )}
      </fieldset>
      <Card title="Stock">
        {/* D-130: one row that fills the width however many fields show; each quantity shows the
            unit inside its box. */}
        <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))]">
          {unitLocked ? (
            <div className="flex flex-col gap-1">
              <p className="font-semibold text-fg">Unit</p>
              <p className="text-fg">{unitLabel ?? ''}</p>
              <p className="text-sm text-fg-muted">{ITEM_FORM_TEXT.unitLocked}</p>
            </div>
          ) : (
            <UnitPicker
              units={units}
              value={draft.unit}
              error={errors.unit}
              onChange={(unit, precision) => {
                onEdit({ unit, precision: String(precision) });
              }}
            />
          )}
          {showPrecision && !unitLocked ? (
            <SelectField
              label="Decimals"
              hint="How precisely this item is counted. Changing the unit fills this in."
              value={draft.precision}
              error={errors.precision}
              onChange={(event) => {
                onEdit({ precision: event.target.value });
              }}
            >
              {['0', '1', '2', '3'].map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </SelectField>
          ) : null}
          {creating ? (
            <TextField
              label="Starting quantity"
              inputMode="decimal"
              autoComplete="off"
              suffix={unitLabel}
              {...text('quantity')}
            />
          ) : null}
          {/* The minimum only: "Reorder up to" left every screen (D-136, D-137). */}
          {canSetLevels ? (
            <TextField
              label="Minimum"
              inputMode="decimal"
              autoComplete="off"
              suffix={unitLabel}
              describedBy={levelsNoteId}
              {...text('minQuantity')}
            />
          ) : null}
          {/* D-136: managers only, after the quantities; the currency's symbol inside the box. */}
          {cost === undefined ? null : (
            <div className="flex flex-col" data-field="unitCost">
              <TextField
                label="Unit cost"
                inputMode="decimal"
                autoComplete="off"
                prefix={currencySymbol(cost.currency)}
                hint={unitCostHint(unitLabel ?? 'unit')}
                describedBy={costCurrencyId}
                {...text('unitCost')}
              />
              <span id={costCurrencyId} className="sr-only">
                {`In ${CURRENCY_NAMES[cost.currency]}s.`}
              </span>
            </div>
          )}
        </div>
        {canSetLevels ? (
          <p
            id={levelsNoteId}
            className="rounded-control bg-low-bg px-3 py-2.5 text-sm text-low-fg"
          >
            {ITEM_FORM_TEXT.minimumNote}
          </p>
        ) : null}
      </Card>
      <Card title="Where it belongs">
        <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-3">
          <CategoryPicker
            companyId={companyId}
            entries={names?.category ?? {}}
            value={draft.categoryId}
            disabled={names === null}
            onChange={(categoryId) => {
              onEdit({ categoryId });
            }}
          />
          {pick('supplier', 'supplierId', 'Supplier')}
          {pick('location', 'locationId', 'Location')}
        </div>
      </Card>
      <Card title="More details">
        <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
          {hidden.has('sku') ? null : (
            <div data-field="sku" className="flex flex-col">
              <TextField
                label="SKU"
                labelAside={aside('sku', 'SKU', { sku: '' })}
                maxLength={64}
                autoComplete="off"
                {...text('sku')}
              />
            </div>
          )}
          {hidden.has('orderLink') ? null : (
            <div data-field="orderLink" className="flex flex-col">
              <TextField
                label="Order link"
                labelAside={aside('orderLink', 'Order link', { orderLink: '' })}
                hint="Where to order this when it runs out, such as the shop’s page for it, like shop.example.com/item."
                type="url"
                inputMode="url"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                {...text('orderLink')}
              />
            </div>
          )}
        </div>
        {hidden.has('description') ? null : (
          <div data-field="description" className="flex flex-col">
            <TextArea
              label="Description"
              labelAside={aside('description', 'Description', { description: '' })}
              maxLength={2000}
              {...text('description')}
            />
          </div>
        )}
        {shown.map((entry) => (
          <div
            key={entry.id}
            data-custom-field={entry.id}
            data-field={customKey(entry.id)}
            className="flex flex-col"
          >
            <CustomFieldInput
              entry={entry}
              value={draft.custom[entry.id] ?? ''}
              previous={previous?.custom[entry.id]}
              error={errors.custom?.[entry.id]}
              creating={creating}
              labelAside={
                entry.field.required
                  ? undefined
                  : aside(customKey(entry.id), entry.field.label, {
                      custom: { ...draft.custom, [entry.id]: '' },
                    })
              }
              onChange={(value) => {
                keep(entry.id);
                onEdit({ custom: { ...draft.custom, [entry.id]: value } });
              }}
            />
          </div>
        ))}
        {removable !== undefined ? (
          <AddFieldMenu
            fields={removedList}
            buttonRef={addRef}
            onRestore={(key) => {
              removable.onRestore(key);
              if (key.startsWith('custom:')) keep(key.slice('custom:'.length));
              setFocusAfter(key);
            }}
          />
        ) : null}
        {addField !== undefined &&
        addField.canCreate !== null &&
        (addField.canCreate || addableFields(fields, listed).length > 0) ? (
          <>
            {/* The last thing in More details (D-130). */}
            <button
              type="button"
              className="inline-flex min-h-11 items-center gap-2 self-start rounded-full border border-dashed border-control-border bg-surface px-4 font-bold text-fg hover:bg-surface-sunken"
              onClick={() => {
                setPanelOpen(true);
              }}
            >
              <Icon icon={Plus} className="size-4" strokeWidth={2.6} />
              {addField.canCreate ? ADD_FIELD_MESSAGES.title : ADD_FIELD_MESSAGES.titleExisting}
            </button>
            <AddFieldPanel
              open={panelOpen}
              companyId={companyId}
              addable={addableFields(fields, listed)}
              onUse={(id) => {
                keep(id);
                setFocusOn(id);
              }}
              onCreated={addField.read}
              onEntitlementChange={addField.onEntitlementChange}
              canCreate={addField.canCreate}
              onClose={() => {
                setPanelOpen(false);
              }}
            />
          </>
        ) : null}
      </Card>
      {/* D-130: pinned at the bottom while the form scrolls: over the phone's bar, floating on
          desktop. */}
      <div className="sticky bottom-[calc(4rem+max(0.75rem,env(safe-area-inset-bottom)))] z-10 -mx-4 flex items-center gap-3 border-t border-border bg-chrome px-4 py-3 lg:bottom-4 lg:mx-0 lg:rounded-full lg:border lg:py-3 lg:pr-3 lg:pl-6 lg:shadow-lg">
        {creating ? (
          <p className="mr-auto hidden text-sm text-fg-muted lg:block">{ITEM_FORM_TEXT.enough}</p>
        ) : (
          <span className="mr-auto hidden lg:block" />
        )}
        <Link
          href={cancelHref}
          className="inline-flex min-h-12 flex-none items-center justify-center rounded-full border border-border-strong bg-surface px-5 font-bold text-fg hover:bg-surface-sunken"
        >
          Cancel
        </Link>
        <Button
          type="submit"
          variant={creating ? 'add' : 'primary'}
          className="flex-1 lg:w-auto lg:flex-none lg:px-7"
          busy={busy}
        >
          {busy ? 'Saving…' : submitLabel}
        </Button>
      </div>
    </form>
  );
}
