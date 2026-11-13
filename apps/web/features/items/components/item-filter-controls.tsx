'use client';

import type { ItemSort } from '@pilotbin/shared';
import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';

import { Icon } from '../../../components/ui/icons';
import { DEFAULT_PARAMS, isSearching, type ItemShow, type ListParams } from '../list-params';
import type { NamesState } from '../queries/reference-names';

const SHOW: Array<{ value: ItemShow; label: string; managersOnly?: true }> = [
  { value: 'all', label: 'All' },
  { value: 'low', label: 'Low stock' },
  { value: 'out', label: 'Out of stock' },
  { value: 'archived', label: 'Archived', managersOnly: true },
];

/** The sort, a pill select since D-132; Out of stock always lists lowest first (D-116). */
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

/** A dot before Low stock and Out of stock, in the status colours (D-132). */
const SHOW_DOT: Partial<Record<ItemShow, string>> = { low: 'bg-low-icon', out: 'bg-attention' };

function Toggle({
  pressed,
  disabled = false,
  dot,
  onClick,
  children,
}: {
  pressed: boolean;
  disabled?: boolean;
  dot?: string | undefined;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex min-h-11 flex-none items-center gap-1.5 rounded-full px-4 text-sm font-bold whitespace-nowrap disabled:cursor-not-allowed disabled:border-0 disabled:bg-disabled-bg disabled:text-disabled-fg ${
        pressed && !disabled
          ? 'bg-primary text-on-primary'
          : 'border border-control-border bg-surface text-fg hover:enabled:bg-surface-sunken'
      }`}
    >
      {dot !== undefined ? (
        <span aria-hidden="true" className={`size-2 flex-none rounded-full ${dot}`} />
      ) : null}
      {children}
    </button>
  );
}

/** A compact pill select; its name is a hidden label, as the pill shows the choice (D-132). */
function PillSelect({
  label,
  value,
  disabled = false,
  describedBy,
  stacked = false,
  onChange,
  children,
}: {
  label: string;
  /** In the phone's Filters sheet: full width, one under the other. */
  stacked?: boolean;
  value: string;
  disabled?: boolean;
  describedBy?: string | undefined;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <label className={`relative flex min-w-0 flex-1 ${stacked ? '' : 'lg:flex-none'}`}>
      <span className="sr-only">{label}</span>
      <select
        value={value}
        disabled={disabled}
        aria-describedby={describedBy}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        className={`min-h-11 w-full min-w-0 appearance-none truncate rounded-full border border-control-border bg-surface py-0 pr-10 pl-4 text-sm font-semibold text-fg hover:enabled:bg-surface-sunken disabled:cursor-not-allowed disabled:border-0 disabled:bg-disabled-bg disabled:text-disabled-fg ${stacked ? '' : 'lg:w-auto lg:max-w-64'}`}
      >
        {children}
      </select>
      <Icon
        icon={ChevronDown}
        className="pointer-events-none absolute top-1/2 right-3.5 size-4 -translate-y-1/2 text-fg-muted"
      />
    </label>
  );
}

export const FILTER_MESSAGES = {
  button: 'Filters',
  active: (count: number) => `Filters, ${String(count)} active`,
  title: 'Filters',
  clear: 'Clear all',
  done: 'Done',
} as const;

/**
 * What the Filters button counts (D-184): Show other than All, a "Filter by" choice, and a sort
 * other than Name while the sort applies (a search or Out of stock turns it off). The search is
 * not counted: it is beside the button.
 */
export function activeFilterCount(params: ListParams): number {
  const sortOff = isSearching(params) || params.show === 'out';
  return (
    (params.show !== DEFAULT_PARAMS.show ? 1 : 0) +
    (params.facet !== null ? 1 : 0) +
    (!sortOff && params.sort !== DEFAULT_PARAMS.sort ? 1 : 0)
  );
}

/** "Clear all": Show, Filter by and the sort back to their defaults; the search stays. */
export function clearFilters(params: ListParams): ListParams {
  return {
    ...params,
    show: DEFAULT_PARAMS.show,
    facet: DEFAULT_PARAMS.facet,
    sort: DEFAULT_PARAMS.sort,
  };
}

/** The sort's note, when the sort is off (a search, Out of stock), else null. */
export function sortNoteOf(params: ListParams): string | null {
  const searching = isSearching(params);
  return searching
    ? `${SEARCH_SORT_NOTE}${params.show === 'out' ? ` ${OUT_SEARCH_NOTE}` : ''}`
    : params.show === 'out'
      ? OUT_SORT_NOTE
      : null;
}

/**
 * Show, "Filter by" and the sort (D-132): a row in the desktop toolbar, or stacked in the phone's
 * Filters sheet. While a search is active the sort is off, with a note: a prefix search runs in
 * name order (D-076); so is Out of stock, which can't be searched (D-116). Out of stock turns the
 * sort off too: it always lists lowest first.
 */
export function FilterControls({
  params,
  isManager,
  names,
  noteId,
  stacked,
  onChange,
}: {
  params: ListParams;
  isManager: boolean;
  names: NamesState;
  /** The note's ID, for the sort's aria-describedby. */
  noteId: string;
  stacked: boolean;
  onChange: (next: ListParams) => void;
}) {
  const searching = isSearching(params);
  const sortOff = searching || params.show === 'out';
  const sortNote = sortNoteOf(params);
  // While the sort is off, it shows the order the list is really in.
  const sortValue: ItemSort = searching ? 'name' : params.show === 'out' ? 'quantity' : params.sort;
  const facetValue = params.facet === null ? '' : `${params.facet.field}:${params.facet.id}`;
  return (
    <>
      <div
        role="group"
        aria-label="Show"
        className={
          stacked
            ? 'flex flex-wrap gap-2'
            : '-mx-4 flex gap-2 overflow-x-auto px-4 py-0.5 lg:mx-0 lg:flex-wrap lg:overflow-visible lg:px-0'
        }
      >
        {SHOW.filter((s) => isManager || s.managersOnly !== true).map((s) => (
          <Toggle
            key={s.value}
            pressed={params.show === s.value}
            disabled={searching && s.value === 'out'}
            dot={SHOW_DOT[s.value]}
            onClick={() => {
              onChange({ ...params, show: s.value });
            }}
          >
            {s.label}
          </Toggle>
        ))}
      </div>
      <div className={stacked ? 'flex flex-col gap-3' : 'flex gap-2'}>
        <PillSelect
          label="Filter by"
          value={facetValue}
          stacked={stacked}
          disabled={names.state !== 'ready'}
          onChange={(value) => {
            const [field, id] = value.split(':');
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
        </PillSelect>
        <PillSelect
          label="Sort by"
          value={sortValue}
          stacked={stacked}
          disabled={sortOff}
          describedBy={sortNote !== null ? noteId : undefined}
          onChange={(value) => {
            onChange({ ...params, sort: value as ItemSort });
          }}
        >
          {SORTS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </PillSelect>
      </div>
    </>
  );
}
