'use client';

import type { CompanyId } from '@pilotbin/shared';
import { useState } from 'react';

import { SelectField } from '../../../components/ui/select-field';
import { EntryDialog } from '../../catalog/components/entry-dialog';
import type { NamedEntry } from '../queries/reference-names';

const NEW = '__new__';

const WORDS = {
  supplier: { label: 'Supplier', none: 'No supplier', add: 'New supplier…' },
  location: { label: 'Location', none: 'No location', add: 'New location…' },
} as const;

/**
 * The supplier or the location (D-152), mirroring "New category…" (CategoryPicker): for managers
 * (`canCreate`; the server refuses anyone else, manage_catalog), "New supplier…" or "New
 * location…" at the end opens the Catalog's own dialog with all its fields and checks. Saved, the
 * entry is selected and added to the session's names (the dialog remembers it, no extra read);
 * cancelled, the dropdown keeps its value, since it never changed. Archived entries aren't
 * offered, except the one an edited item already has.
 */
export function ReferencePicker({
  companyId,
  kind,
  entries,
  value,
  disabled,
  canCreate,
  onChange,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  kind: 'supplier' | 'location';
  entries: Record<string, NamedEntry>;
  value: string;
  disabled: boolean;
  canCreate: boolean;
  onChange: (id: string) => void;
  onEntitlementChange: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [added, setAdded] = useState<Record<string, NamedEntry>>({});
  const words = WORDS[kind];
  const options = Object.entries({ ...entries, ...added })
    .filter(([id, entry]) => entry.status === 'active' || id === value)
    .sort(([, a], [, b]) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return (
    <>
      <SelectField
        label={words.label}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          if (event.target.value === NEW) setAsking(true);
          else onChange(event.target.value);
        }}
      >
        <option value="">{words.none}</option>
        {options.map(([id, entry]) => (
          <option key={id} value={id}>
            {entry.name}
            {entry.status === 'archived' ? ' (archived)' : ''}
          </option>
        ))}
        {canCreate ? <option value={NEW}>{words.add}</option> : null}
      </SelectField>
      {canCreate ? (
        <EntryDialog
          companyId={companyId}
          kind={kind}
          request={asking ? { mode: 'add' } : null}
          onClose={() => {
            setAsking(false);
          }}
          onDone={(_message, entry) => {
            setAsking(false);
            if (entry === undefined) return;
            setAdded((current) => ({
              ...current,
              [entry.id]: { name: entry.name, status: 'active' },
            }));
            onChange(entry.id);
          }}
          onEntitlementChange={onEntitlementChange}
        />
      ) : null}
    </>
  );
}
