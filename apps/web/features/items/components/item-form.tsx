'use client';

import type { CompanyId, FieldWithId, Unit } from '@pilotbin/shared';
import Link from 'next/link';
import { useEffect, useRef, type ReactNode, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { SelectField } from '../../../components/ui/select-field';
import { TextArea } from '../../../components/ui/text-area';
import { TextField } from '../../../components/ui/text-field';
import type { ItemDraft, ItemErrors } from '../item-form';
import type { ReferenceNames } from '../queries/reference-names';
import { CategoryPicker } from './category-picker';
import { CustomFieldInput } from './custom-field-input';
import { UnitPicker } from './unit-picker';

export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-4 rounded-card border border-border bg-surface p-5">
      <legend className="float-left mb-1 text-xl font-bold text-fg">{title}</legend>
      {children}
    </fieldset>
  );
}

/**
 * The item form for create and edit (D-080). Errors sit under their fields; a refused save shows
 * one message at the top and takes focus. Minimum and reorder level are for managers only
 * (D-077); the starting quantity only when creating (afterwards stock changes by movements).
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
  onEdit: (patch: Partial<ItemDraft>) => void;
  onSubmit: () => void;
}) {
  const alertRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (failure !== null) alertRef.current?.focus();
  }, [failure]);
  const text = (
    field:
      'name' | 'orderLink' | 'sku' | 'description' | 'quantity' | 'minQuantity' | 'reorderTarget',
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
        label={`${label} (optional)`}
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
      className="flex flex-col gap-5"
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
      <Card title="Item">
        <TextField
          label="Name"
          required
          aria-required
          maxLength={120}
          autoComplete="off"
          {...text('name')}
        />
        <TextField
          label="Order link (optional)"
          hint="Where to order this when it runs out, such as the shop’s page for it, like shop.example.com/item."
          type="url"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          {...text('orderLink')}
        />
        <TextField label="SKU (optional)" maxLength={64} autoComplete="off" {...text('sku')} />
        <TextArea label="Description (optional)" maxLength={2000} {...text('description')} />
      </Card>
      <Card title="Where it belongs">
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
      </Card>
      <Card title="Stock">
        <UnitPicker
          units={units}
          value={draft.unit}
          error={errors.unit}
          onChange={(unit, precision) => {
            onEdit({ unit, precision: String(precision) });
          }}
        />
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
        {creating ? (
          <TextField
            label="Starting quantity"
            inputMode="decimal"
            autoComplete="off"
            {...text('quantity')}
          />
        ) : null}
        {canSetLevels ? (
          <>
            <TextField
              label="Minimum (optional)"
              hint="At or below this, the item shows as low stock. Leave empty not to track it."
              inputMode="decimal"
              autoComplete="off"
              {...text('minQuantity')}
            />
            <TextField
              label="Reorder up to (optional)"
              inputMode="decimal"
              autoComplete="off"
              {...text('reorderTarget')}
            />
          </>
        ) : null}
      </Card>
      {fields.length > 0 ? (
        <Card title="Custom fields">
          {fields.map((entry) => (
            <CustomFieldInput
              key={entry.id}
              entry={entry}
              value={draft.custom[entry.id] ?? ''}
              previous={previous?.custom[entry.id]}
              error={errors.custom?.[entry.id]}
              creating={creating}
              onChange={(value) => {
                onEdit({ custom: { ...draft.custom, [entry.id]: value } });
              }}
            />
          ))}
        </Card>
      ) : null}
      {photo}
      <div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-start">
        <Button
          type="submit"
          variant={creating ? 'attention' : 'primary'}
          className="sm:w-auto"
          busy={busy}
        >
          {busy ? 'Saving…' : submitLabel}
        </Button>
        <Link
          href={cancelHref}
          className="inline-flex min-h-12 items-center justify-center rounded-control border border-border-strong bg-surface px-4 font-semibold text-fg hover:bg-surface-sunken sm:w-auto"
        >
          Cancel
        </Link>
      </div>
    </form>
  );
}
