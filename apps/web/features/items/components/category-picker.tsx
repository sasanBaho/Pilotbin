'use client';

import { referenceNameSchema, type CompanyId } from '@pilotbin/shared';
import { useState, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { SelectField } from '../../../components/ui/select-field';
import { TextField } from '../../../components/ui/text-field';
import { newRequestId } from '../../../lib/ids';
import { createReferenceEntry } from '../../catalog/api/catalog-client';
import { newCategoryMessage } from '../item-errors';
import { rememberReferenceName, type NamedEntry } from '../queries/reference-names';

const NEW = '__new__';

/**
 * The category, with "New category…" at the end for every member (D-077): a small dialog that
 * creates it, selects it, and adds it to the session's names (no extra read). Archived
 * categories aren't offered, except the one an edited item already has.
 */
export function CategoryPicker({
  companyId,
  entries,
  value,
  disabled,
  onChange,
}: {
  companyId: CompanyId;
  entries: Record<string, NamedEntry>;
  value: string;
  disabled?: boolean;
  onChange: (id: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [added, setAdded] = useState<Record<string, NamedEntry>>({});
  const all = { ...entries, ...added };
  const options = Object.entries(all)
    .filter(([id, entry]) => entry.status === 'active' || id === value)
    .sort(([, a], [, b]) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return (
    <>
      <SelectField
        label="Category"
        value={value}
        disabled={disabled}
        onChange={(event) => {
          if (event.target.value === NEW) setAsking(true);
          else onChange(event.target.value);
        }}
      >
        <option value="">No category</option>
        {options.map(([id, entry]) => (
          <option key={id} value={id}>
            {entry.name}
            {entry.status === 'archived' ? ' (archived)' : ''}
          </option>
        ))}
        <option value={NEW}>New category…</option>
      </SelectField>
      <NewCategoryDialog
        companyId={companyId}
        open={asking}
        onCancel={() => {
          setAsking(false);
        }}
        onCreated={(id, name) => {
          const entry: NamedEntry = { name, status: 'active' };
          rememberReferenceName(companyId, 'category', id, entry);
          setAdded((current) => ({ ...current, [id]: entry }));
          setAsking(false);
          onChange(id);
        }}
      />
    </>
  );
}

function NewCategoryDialog({
  companyId,
  open,
  onCancel,
  onCreated,
}: {
  companyId: CompanyId;
  open: boolean;
  onCancel: () => void;
  onCreated: (id: string, name: string) => void;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestId] = useState(() => newRequestId());
  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const parsed = referenceNameSchema.safeParse(name);
    if (!parsed.success) {
      setError(name.trim() === '' ? 'Name the category.' : parsed.error.issues[0]?.message);
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      const { id } = await createReferenceEntry(companyId, requestId, {
        kind: 'category',
        name: parsed.data,
      });
      onCreated(id, parsed.data);
    } catch (failed) {
      setFailure(newCategoryMessage(failed, parsed.data));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} title="New category" onCancel={onCancel}>
      <form noValidate className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        {failure !== null ? <FormAlert tone="error">{failure}</FormAlert> : null}
        <TextField
          label="Category name"
          requiredMark
          value={name}
          error={error}
          maxLength={80}
          autoComplete="off"
          onChange={(event) => {
            setName(event.target.value);
            setError(undefined);
          }}
        />
        <Button type="submit" variant="attention" busy={busy}>
          {busy ? 'Adding…' : 'Add category'}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </form>
    </Dialog>
  );
}
