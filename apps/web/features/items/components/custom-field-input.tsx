'use client';

import { selectableOptions, type FieldWithId } from '@pilotbin/shared';

import { SelectField } from '../../../components/ui/select-field';
import { TextField } from '../../../components/ui/text-field';

/**
 * One custom field's input (D-074, D-080). A choice list offers active options only, plus the
 * archived one an edited item already has (marked). Yes/no is a choice, so "not set" stays
 * possible. Required fields say so: they apply to new items.
 */
export function CustomFieldInput({
  entry,
  value,
  previous,
  error,
  creating,
  onChange,
}: {
  entry: FieldWithId;
  value: string;
  previous: string | undefined;
  error: string | undefined;
  creating: boolean;
  onChange: (value: string) => void;
}) {
  const { field } = entry;
  const label = `${field.label}${field.required && creating ? ' (required)' : ' (optional)'}`;
  const change = (event: { target: { value: string } }) => {
    onChange(event.target.value);
  };
  if (field.type === 'select') {
    const options = selectableOptions(field);
    const kept = field.options?.find((o) => o.id === previous && o.status === 'archived');
    return (
      <SelectField label={label} value={value} error={error} onChange={change}>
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
      <SelectField label={label} value={value} error={error} onChange={change}>
        <option value="">Not set</option>
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </SelectField>
    );
  }
  return (
    <TextField
      label={label}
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
