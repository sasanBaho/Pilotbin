'use client';

import { useMemo } from 'react';

import { SelectField } from '../../../components/ui/select-field';
import { TextField } from '../../../components/ui/text-field';
import { LABELS_MESSAGES as M } from '../labels-messages';
import type { LabelChoice } from '../queries/use-label-items';

/** At most this many rows on screen; search and the category narrow the rest. */
export const SHOWN_CAP = 200;

export interface ChecklistFilter {
  search: string;
  categoryId: string;
}

/** The items a filter shows: name or SKU containing the search (any case), in the category. */
export function filterChoices(items: readonly LabelChoice[], filter: ChecklistFilter) {
  const needle = filter.search.trim().toLowerCase();
  return items.filter(
    (item) =>
      (filter.categoryId === '' || item.categoryId === filter.categoryId) &&
      (needle === '' ||
        item.nameLower.includes(needle) ||
        (item.sku?.toLowerCase().includes(needle) ?? false)),
  );
}

/** "Choose items" (D-179 §5): a filterable checklist of the active items. */
export function ItemChecklist({
  items,
  categories,
  filter,
  onFilter,
  chosen,
  onChosen,
}: {
  items: readonly LabelChoice[];
  categories: ReadonlyArray<{ id: string; name: string }>;
  filter: ChecklistFilter;
  onFilter: (filter: ChecklistFilter) => void;
  chosen: ReadonlySet<string>;
  onChosen: (chosen: Set<string>) => void;
}) {
  const matching = useMemo(() => filterChoices(items, filter), [items, filter]);
  const shown = matching.slice(0, SHOWN_CAP);
  const toggle = (id: string, on: boolean) => {
    const next = new Set(chosen);
    if (on) next.add(id);
    else next.delete(id);
    onChosen(next);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          label={M.search}
          type="search"
          value={filter.search}
          onChange={(event) => {
            onFilter({ ...filter, search: event.target.value });
          }}
        />
        {categories.length > 0 ? (
          <SelectField
            label={M.category}
            value={filter.categoryId}
            onChange={(event) => {
              onFilter({ ...filter, categoryId: event.target.value });
            }}
          >
            <option value="">{M.anyCategory}</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </SelectField>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="inline-flex min-h-11 items-center rounded-full border border-border-strong bg-surface px-4 font-semibold text-fg hover:bg-surface-sunken"
          onClick={() => {
            onChosen(new Set([...chosen, ...shown.map((item) => item.id)]));
          }}
        >
          {M.selectShown}
        </button>
        <button
          type="button"
          className="inline-flex min-h-11 items-center rounded-full border border-border-strong bg-surface px-4 font-semibold text-fg hover:bg-surface-sunken"
          onClick={() => {
            onChosen(new Set());
          }}
        >
          {M.clear}
        </button>
        <p className="text-fg-muted" aria-live="polite">
          {M.chosenCount(chosen.size)}
        </p>
      </div>
      {shown.length === 0 ? (
        <p className="text-fg-muted">{M.noneMatch}</p>
      ) : (
        <fieldset className="flex flex-col rounded-card border border-border bg-surface">
          <legend className="sr-only">{M.chosen}</legend>
          {shown.map((item) => (
            <label
              key={item.id}
              className="flex min-h-12 items-center gap-3 border-b border-border px-4 py-2 last:border-b-0"
            >
              <input
                type="checkbox"
                className="size-5 flex-none"
                checked={chosen.has(item.id)}
                onChange={(event) => {
                  toggle(item.id, event.target.checked);
                }}
              />
              <span className="min-w-0 [overflow-wrap:anywhere] text-fg">
                {item.name}
                {item.sku ? <span className="text-fg-muted"> · {item.sku}</span> : null}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {matching.length > shown.length ? (
        <p className="text-sm text-fg-muted">{M.shownCap(shown.length, matching.length)}</p>
      ) : null}
    </div>
  );
}
