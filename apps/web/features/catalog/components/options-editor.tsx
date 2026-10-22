'use client';

import { MAX_SELECT_OPTIONS } from '@pilotbin/shared';
import { useRef } from 'react';

import { Button } from '../../../components/ui/button';
import { ErrorIcon, TextField } from '../../../components/ui/text-field';
import { newOption, type OptionDraft } from '../field-form';

/**
 * A choice list's options, in order (D-072). A saved option can be renamed or archived, and an
 * archived one restored, but never removed: items that use it still show it. A row added in
 * this edit and not saved yet can still be removed.
 */
export function OptionsEditor({
  options,
  errors,
  listError,
  onChange,
}: {
  options: OptionDraft[];
  errors: Record<string, string> | undefined;
  listError: string | undefined;
  onChange: (options: OptionDraft[]) => void;
}) {
  const listRef = useRef<HTMLOListElement>(null);
  const set = (id: string, patch: Partial<OptionDraft>) => {
    onChange(options.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  };

  function add() {
    onChange([...options, newOption()]);
    // After it renders: put the cursor in the new row.
    setTimeout(() => {
      listRef.current?.querySelector<HTMLInputElement>('li:last-child input')?.focus();
    });
  }

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="text-sm font-semibold text-fg">Options</legend>
      <p className="text-sm text-fg-muted">
        Archive an option you no longer offer: items that use it keep showing it.
      </p>
      <ol ref={listRef} className="flex flex-col gap-3">
        {options.map((option, index) => {
          const archived = option.status === 'archived';
          const name =
            option.label.trim() === '' ? `option ${String(index + 1)}` : option.label.trim();
          return (
            <li key={option.id} className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <TextField
                  label={`Option ${String(index + 1)}${archived ? ' (archived)' : ''}`}
                  value={option.label}
                  error={errors?.[option.id]}
                  autoComplete="off"
                  onChange={(event) => {
                    set(option.id, { label: event.target.value });
                  }}
                />
              </div>
              {/* Beside the input at every width, so a long list stays short. */}
              <div className="mt-6 flex-none">
                <Button
                  variant="secondary"
                  aria-label={
                    option.saved ? `${archived ? 'Restore' : 'Archive'} ${name}` : `Remove ${name}`
                  }
                  onClick={() => {
                    if (!option.saved) onChange(options.filter((o) => o.id !== option.id));
                    else set(option.id, { status: archived ? 'active' : 'archived' });
                  }}
                >
                  {option.saved ? (archived ? 'Restore' : 'Archive') : 'Remove'}
                </Button>
              </div>
            </li>
          );
        })}
      </ol>
      {listError !== undefined ? (
        <p className="flex items-start gap-1 text-sm font-medium text-danger">
          <ErrorIcon />
          {listError}
        </p>
      ) : null}
      {options.length < MAX_SELECT_OPTIONS ? (
        <Button variant="secondary" className="sm:w-auto sm:self-start" onClick={add}>
          Add option
        </Button>
      ) : null}
    </fieldset>
  );
}
