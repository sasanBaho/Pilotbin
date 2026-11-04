'use client';

import { mappingCanCreate, type DecimalSeparator, type QuantityMode } from '@pilotbin/shared';
import { useId } from 'react';

import { Switch } from '../../../components/ui/switch';
import type { ImportDraft } from '../import-draft';
import { IMPORT_TEXT, markOf } from '../import-text';

const T = IMPORT_TEXT.options;

/**
 * The Options step (D-159 §5.4): how rows match, what happens to items you have, new items, the
 * quantity mode and unknown names. **The quantity cards start with nothing selected** (§17 Q2),
 * and the decimal question, asked only when the file reads either way, too (§6).
 */
export function OptionsStep({
  draft,
  ask,
  onDraft,
}: {
  draft: ImportDraft;
  /** The value the decimal question asks about, or null when it isn't asked. */
  ask: string | null;
  onDraft: (draft: ImportDraft) => void;
}) {
  const options = draft.options;
  const set = (change: Partial<ImportDraft['options']>) => {
    onDraft({ ...draft, options: { ...options, ...change } });
  };
  const canCreate = mappingCanCreate(draft.mapping);

  return (
    <div className="flex flex-col gap-4">
      <Choices
        legend={T.matchBy}
        value={options.matchKey}
        choices={[
          ['sku', T.matchSku],
          ['name', T.matchName],
        ]}
        onChange={(matchKey) => {
          set({ matchKey });
        }}
      />
      <Choices
        legend={T.existing}
        value={options.existing}
        choices={[
          ['update', T.existingUpdate],
          ['skip', T.existingSkip],
          ['fail', T.existingFail],
        ]}
        onChange={(existing) => {
          set({ existing });
        }}
      />
      <div className="rounded-card border border-border bg-surface p-4">
        {canCreate ? (
          <Switch
            label={T.createNew}
            checked={options.createNew}
            onChange={(createNew) => {
              set({ createNew });
            }}
          />
        ) : (
          <p className="text-fg-muted">{T.createNewOff}</p>
        )}
      </div>
      <Choices<QuantityMode>
        legend={T.quantities}
        value={options.quantityMode ?? null}
        choices={(['set', 'add', 'ignore'] as const).map((mode) => [mode, ...T.modes[mode]])}
        onChange={(quantityMode) => {
          set({ quantityMode });
        }}
      />
      {ask === null ? null : (
        <Choices<DecimalSeparator>
          legend={T.decimalQuestion(ask)}
          value={draft.decimalAnswer ?? null}
          choices={[
            [markOf(ask), T.decimalMark(ask)],
            [markOf(ask) === ',' ? '.' : ',', T.thousandsMark(ask)],
          ]}
          onChange={(decimalAnswer) => {
            onDraft({ ...draft, decimalAnswer });
          }}
        />
      )}
      <Choices
        legend={T.unknownRefs}
        value={options.unknownRefs}
        choices={[
          ['create', T.refsCreate],
          ['blank', T.refsBlank],
          ['error', T.refsError],
        ]}
        onChange={(unknownRefs) => {
          set({ unknownRefs });
        }}
      />
    </div>
  );
}

/** A radio group as cards: a legend, then each choice with its optional explanation. */
function Choices<V extends string>({
  legend,
  value,
  choices,
  onChange,
}: {
  legend: string;
  /** null: nothing selected yet. */
  value: V | null;
  choices: ReadonlyArray<readonly [V, string, string?]>;
  onChange: (value: V) => void;
}) {
  const name = useId();
  return (
    <fieldset className="flex flex-col gap-2 rounded-card border border-border bg-surface p-4">
      <legend className="float-left mb-2 w-full font-bold text-fg">{legend}</legend>
      {choices.map(([key, label, description]) => (
        <label
          key={key}
          className="flex min-h-12 cursor-pointer items-start gap-3 rounded-control border border-border px-3 py-3 has-checked:border-2 has-checked:border-primary has-checked:bg-surface-sunken"
        >
          <input
            type="radio"
            name={name}
            value={key}
            checked={value === key}
            onChange={() => {
              onChange(key);
            }}
            className="mt-1 size-5 flex-none accent-primary"
          />
          <span className="flex flex-col gap-0.5">
            <span className="font-semibold text-fg">{label}</span>
            {description === undefined ? null : (
              <span className="text-sm text-fg-muted">{description}</span>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
