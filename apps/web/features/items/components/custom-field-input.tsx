'use client';

import { selectableOptions, type FieldWithId } from '@pilotbin/shared';
import type { ReactNode } from 'react';

import { SelectField } from '../../../components/ui/select-field';
import { TextField } from '../../../components/ui/text-field';

/**
 * One custom field's input (D-074, D-080). A choice list offers active options only, plus the
 * archived one an edited item already has (marked). Yes/no is a choice, so "not set" stays
 * possible. A required field has a red asterisk when creating, where it applies (D-119; no
 * "(optional)" on the others).
 */
export function CustomFieldInput({
  entry,
  value,
  previous,
  error,
  creating,
  labelAside,
  onChange,
}: {
  entry: FieldWithId;
  value: string;
  previous: string | undefined;
  error: string | undefined;
  creating: boolean;
  /** Add item: the field's × (D-119). */
  labelAside?: ReactNode;
  onChange: (value: string) => void;
}) {
  const { field } = entry;
  const label = field.label;
  const marks = { requiredMark: field.required && creating, labelAside };
  const change = (event: { target: { value: string } }) => {
    onChange(event.target.value);
  };
  if (field.type === 'select') {
    const options = selectableOptions(field);
    const kept = field.options?.find((o) => o.id === previous && o.status === 'archived');
    return (
      <SelectField label={label} {...marks} value={value} error={error} onChange={change}>
        <option value="">Not set</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
        {kept !== undefined ? <option value={kept.id}>{kept.label} (archived)</option> : null}
      </SelectField>
    );
  }
  if (field.type === 'boolean') {
    return (
      <SelectField label={label} {...marks} value={value} error={error} onChange={change}>
        <option value="">Not set</option>
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </SelectField>
    );
  }
  return (
    <TextField
      label={label}
      {...marks}
      value={value}
      error={error}
      autoComplete="off"
      {...(field.type === 'number' ? { inputMode: 'decimal' as const } : {})}
      {...(field.type === 'date' ? { type: 'date' } : {})}
      {...(field.type === 'text' ? { maxLength: 500 } : {})}
      onChange={change}
    />
  );
}
