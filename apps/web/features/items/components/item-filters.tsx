'use client';

import type { ItemSort } from '@pilotbin/shared';
import { ChevronDown } from 'lucide-react';
import { useId, type ReactNode } from 'react';

import { Icon } from '../../../components/ui/icons';
import { isSearching, type ItemShow, type ListParams } from '../list-params';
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
  onChange,
  children,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  describedBy?: string | undefined;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="relative flex min-w-0 flex-1 lg:flex-none">
      <span className="sr-only">{label}</span>
      <select
        value={value}
        disabled={disabled}
        aria-describedby={describedBy}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        className="min-h-11 w-full min-w-0 appearance-none truncate rounded-full border border-control-border bg-surface py-0 pr-10 pl-4 text-sm font-semibold text-fg hover:enabled:bg-surface-sunken disabled:cursor-not-allowed disabled:border-0 disabled:bg-disabled-bg disabled:text-disabled-fg lg:w-auto lg:max-w-64"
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

/**
 * The list's toolbar (D-132): the search, Show (all, low stock, out of stock, archived for
 * managers), one "Filter by" choice (active categories, suppliers and locations), and the sort,
 * in one white card on desktop and stacked on a phone. While a search is active the sort is off,
 * with a note: a prefix search runs in name order (D-076); so is Out of stock, which can't be
 * searched (D-116). Out of stock turns the sort off too: it always lists lowest first.
 */
export function ItemFilters({
  params,
  isManager,
  names,
  search,
  onChange,
}: {
  params: ListParams;
  isManager: boolean;
  names: NamesState;
  /** The search field, first in the toolbar. */
  search?: ReactNode;
  onChange: (next: ListParams) => void;
}) {
  const noteId = useId();
  const searching = isSearching(params);
  const sortOff = searching || params.show === 'out';
  const sortNote = searching
    ? `${SEARCH_SORT_NOTE}${params.show === 'out' ? ` ${OUT_SEARCH_NOTE}` : ''}`
    : params.show === 'out'
      ? OUT_SORT_NOTE
      : null;
  // While the sort is off, it shows the order the list is really in.
  const sortValue: ItemSort = searching ? 'name' : params.show === 'out' ? 'quantity' : params.sort;
  const facetValue = params.facet === null ? '' : `${params.facet.field}:${params.facet.id}`;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-center lg:gap-2.5 lg:rounded-card lg:border lg:border-border lg:bg-surface lg:p-2.5">
        {search !== undefined ? <div className="lg:min-w-72 lg:flex-1">{search}</div> : null}
        <div
          role="group"
          aria-label="Show"
          className="-mx-4 flex gap-2 overflow-x-auto px-4 py-0.5 lg:mx-0 lg:flex-wrap lg:overflow-visible lg:px-0"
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
        <div className="flex gap-2">
          <PillSelect
            label="Filter by"
            value={facetValue}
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
      </div>
      {sortNote !== null ? (
        <p id={noteId} className="text-sm text-fg-muted">
          {sortNote}
        </p>
      ) : null}
    </div>
  );
}
