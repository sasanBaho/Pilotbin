'use client';

import type { ItemSort } from '@pilotbin/shared';
import type { ReactNode } from 'react';

import { SelectField } from '../../../components/ui/select-field';
import { isSearching, type ItemShow, type ListParams } from '../list-params';
import type { NamesState } from '../queries/reference-names';

const SHOW: Array<{ value: ItemShow; label: string; managersOnly?: true }> = [
  { value: 'all', label: 'All' },
  { value: 'low', label: 'Low stock' },
  { value: 'out', label: 'Out of stock' },
  { value: 'archived', label: 'Archived', managersOnly: true },
];

/** Lowest stock first is one tap away (D-079); Out of stock always lists that way (D-116). */
const SORTS: Array<{ value: ItemSort; label: string }> = [
  { value: 'name', label: 'Name' },
  { value: 'quantity', label: 'Lowest stock first' },
  { value: 'updated', label: 'Recently updated' },
];

const FACET_GROUPS = [
  { field: 'categoryId', kind: 'category', label: 'Category' },
  { field: 'supplierId', kind: 'supplier', label: 'Supplier' },
  { field: 'locationId', kind: 'location', label: 'Location' },
] as const;

export const SEARCH_SORT_NOTE =
  'Search results are in name order: name matches first, then SKU matches.';
/** Out of stock is a range on the quantity, so it has one order and isn't searched (D-116). */
export const OUT_SORT_NOTE = 'Out of stock lists the lowest stock first.';
export const OUT_SEARCH_NOTE = 'Out of stock is off while you search.';

function Toggle({
  pressed,
  disabled = false,
  onClick,
  children,
}: {
  pressed: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={`min-h-11 flex-none rounded-control px-4 text-sm font-semibold whitespace-nowrap disabled:cursor-not-allowed disabled:bg-disabled-bg disabled:text-disabled-fg ${
        pressed && !disabled
          ? 'bg-primary text-on-primary'
          : 'border border-border-strong bg-surface text-fg hover:enabled:bg-surface-sunken'
      }`}
    >
      {children}
    </button>
  );
}

/**
 * Show (all, low stock, out of stock, archived for managers), one "Filter by" choice (active
 * categories, suppliers and locations), and the sort. While a search is active the sort is off,
 * with a note: a prefix search runs in name order (D-076); so is Out of stock, which can't be
 * searched (D-116). Out of stock turns the sort off too: it always lists lowest first.
 */
export function ItemFilters({
  params,
  isManager,
  names,
  onChange,
}: {
  params: ListParams;
  isManager: boolean;
  names: NamesState;
  onChange: (next: ListParams) => void;
}) {
  const searching = isSearching(params);
  const sortOff = searching || params.show === 'out';
  const sortNote = searching
    ? `${SEARCH_SORT_NOTE}${params.show === 'out' ? ` ${OUT_SEARCH_NOTE}` : ''}`
    : params.show === 'out'
      ? OUT_SORT_NOTE
      : null;
  const facetValue = params.facet === null ? '' : `${params.facet.field}:${params.facet.id}`;
  return (
    <div className="flex flex-col gap-4">
      <div
        role="group"
        aria-label="Show"
        className="-mx-4 flex gap-2.5 overflow-x-auto px-4 py-1 lg:mx-0 lg:flex-wrap lg:overflow-visible lg:px-0"
      >
        {SHOW.filter((s) => isManager || s.managersOnly !== true).map((s) => (
          <Toggle
            key={s.value}
            pressed={params.show === s.value}
            disabled={searching && s.value === 'out'}
            onClick={() => {
              onChange({ ...params, show: s.value });
            }}
          >
            {s.label}
          </Toggle>
        ))}
      </div>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:gap-6">
        <div className="lg:w-72">
          <SelectField
            label="Filter by"
            value={facetValue}
            disabled={names.state !== 'ready'}
            onChange={(event) => {
              const [field, id] = event.target.value.split(':');
              onChange({
                ...params,
                facet:
                  field === undefined || id === undefined || field === ''
                    ? null
                    : { field: field as 'categoryId', id },
              });
            }}
          >
            <option value="">Any category, supplier or location</option>
            {names.state === 'ready'
              ? FACET_GROUPS.map((group) => {
                  // Active entries only, as in the item form's pickers; an archived one stays
                  // while it is the current choice (an old address), marked (D-082).
                  const entries = Object.entries(names.names[group.kind])
                    .filter(
                      ([id, entry]) =>
                        entry.status === 'active' || facetValue === `${group.field}:${id}`,
                    )
                    .sort(([, a], [, b]) =>
                      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
                    );
                  return entries.length === 0 ? null : (
                    <optgroup key={group.kind} label={group.label}>
                      {entries.map(([id, entry]) => (
                        <option key={id} value={`${group.field}:${id}`}>
                          {entry.name}
                          {entry.status === 'archived' ? ' (archived)' : ''}
                        </option>
                      ))}
                    </optgroup>
                  );
                })
              : null}
          </SelectField>
        </div>
        <div className="flex flex-col gap-1.5">
          {/* A search turns every sort off; a row that scrolled then would hold nothing to focus,
              so keyboard users couldn't scroll it (axe: scrollable-region-focusable). It wraps. */}
          <div
            role="group"
            aria-label="Sort by"
            className={
              sortOff
                ? 'flex flex-wrap gap-2.5 py-1'
                : '-mx-4 flex gap-2.5 overflow-x-auto px-4 py-1 lg:mx-0 lg:flex-wrap lg:overflow-visible lg:px-0'
            }
          >
            {SORTS.map((s) => (
              <Toggle
                key={s.value}
                pressed={params.sort === s.value}
                disabled={sortOff}
                onClick={() => {
                  onChange({ ...params, sort: s.value });
                }}
              >
                {s.label}
              </Toggle>
            ))}
          </div>
          {sortNote !== null ? <p className="text-sm text-fg-muted">{sortNote}</p> : null}
        </div>
      </div>
    </div>
  );
}
