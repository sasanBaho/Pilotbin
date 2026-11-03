'use client';

import { unitLabelSchema, type Unit } from '@pilotbin/shared';
import { useState, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { SelectField } from '../../../components/ui/select-field';
import { TextField } from '../../../components/ui/text-field';
import type { ItemDraft } from '../item-form';

const OTHER = '__other__';
const DECIMALS = ['0', '1', '2', '3'];

/**
 * The unit (FR-INV-03a, D-049, D-071): the company's units, then "Other…", which asks for a
 * label and its decimal places. "Other" itself is never stored; the server adds the new unit with
 * the item, or uses an existing one that matches ignoring case. Picking a unit sets the item's
 * precision to the unit's; no item form asks for it separately (D-146).
 */
export function UnitPicker({
  units,
  value,
  error,
  disabled,
  onChange,
}: {
  units: readonly Unit[];
  value: ItemDraft['unit'];
  error: string | undefined;
  disabled?: boolean;
  onChange: (unit: ItemDraft['unit'], precision: number) => void;
}) {
  const [asking, setAsking] = useState(false);
  const other = 'other' in value ? value.other : null;
  return (
    <>
      <SelectField
        label="Unit"
        value={'label' in value ? value.label : OTHER}
        error={error}
        disabled={disabled}
        onChange={(event) => {
          if (event.target.value === OTHER) {
            setAsking(true);
            return;
          }
          const unit = units.find((u) => u.label === event.target.value);
          if (unit !== undefined) onChange({ label: unit.label }, unit.precision);
        }}
      >
        {'label' in value && value.label === '' ? <option value="">Choose a unit</option> : null}
        {units.map((u) => (
          <option key={u.label} value={u.label}>
            {u.label}
          </option>
        ))}
        <option value={OTHER}>{other === null ? 'Other…' : `${other.label} (new)`}</option>
      </SelectField>
      <OtherUnitDialog
        open={asking}
        onCancel={() => {
          setAsking(false);
        }}
        onDone={(label, precision) => {
          setAsking(false);
          onChange({ other: { label, precision } }, precision);
        }}
      />
    </>
  );
}

function OtherUnitDialog({
  open,
  onCancel,
  onDone,
}: {
  open: boolean;
  onCancel: () => void;
  onDone: (label: string, precision: number) => void;
}) {
  const [label, setLabel] = useState('');
  const [decimals, setDecimals] = useState('0');
  const [error, setError] = useState<string | undefined>();
  function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = unitLabelSchema.safeParse(label);
    if (!parsed.success) {
      setError(
        label.trim() === ''
          ? 'Name the unit, like crate or sheet.'
          : (parsed.error.issues[0]?.message ?? 'Check the unit.'),
      );
      return;
    }
    onDone(parsed.data, Number(decimals));
  }
  return (
    <Dialog open={open} title="Another unit" onCancel={onCancel}>
      <form noValidate className="flex flex-col gap-4" onSubmit={submit}>
        <p className="text-fg-muted">
          It joins the company’s unit list when you save the item. If it matches a unit already
          there, that unit is used.
        </p>
        <TextField
          label="Unit name"
          requiredMark
          value={label}
          error={error}
          maxLength={40}
          autoComplete="off"
          onChange={(event) => {
            setLabel(event.target.value);
            setError(undefined);
          }}
        />
        <SelectField
          label="Decimal places"
          hint="0 for whole pieces, 2 for litres or metres."
          value={decimals}
          onChange={(event) => {
            setDecimals(event.target.value);
          }}
        >
          {DECIMALS.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </SelectField>
        <Button type="submit">Use this unit</Button>
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </form>
    </Dialog>
  );
}
