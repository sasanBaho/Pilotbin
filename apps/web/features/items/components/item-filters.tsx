'use client';

import { SlidersHorizontal } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { Icon } from '../../../components/ui/icons';
import type { ListParams } from '../list-params';
import type { NamesState } from '../queries/reference-names';
import {
  activeFilterCount,
  clearFilters,
  FILTER_MESSAGES,
  FilterControls,
  sortNoteOf,
} from './item-filter-controls';

export {
  activeFilterCount,
  clearFilters,
  FILTER_MESSAGES,
  OUT_SEARCH_NOTE,
  OUT_SORT_NOTE,
  SEARCH_SORT_NOTE,
} from './item-filter-controls';

/**
 * The list's toolbar (D-132; phones since D-184). From 1024 px one white card: the search, Show
 * (all, low stock, out of stock, archived for managers), one "Filter by" choice (active
 * categories, suppliers and locations) and the sort, with the sort's note under it. On phones
 * the search shares its row with an icon-only **Filters** button (a badge counts what is set,
 * `activeFilterCount`), which opens the same controls in a bottom sheet with **Clear all**. Every
 * change applies at once, to the page address, as before: the same URLs and saved list state.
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
  const sheetNoteId = useId();
  const [open, setOpen] = useState(false);
  const sortNote = sortNoteOf(params);
  const count = activeFilterCount(params);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-center lg:gap-2.5 lg:rounded-card lg:border lg:border-border lg:bg-surface lg:p-2.5">
        <div className="flex items-center gap-2 lg:min-w-72 lg:flex-1">
          {search !== undefined ? <div className="min-w-0 flex-1">{search}</div> : null}
          <button
            type="button"
            aria-label={count === 0 ? FILTER_MESSAGES.button : FILTER_MESSAGES.active(count)}
            aria-haspopup="dialog"
            onClick={() => {
              setOpen(true);
            }}
            className="relative grid size-12 flex-none place-items-center rounded-full border border-control-border bg-surface text-fg hover:bg-surface-sunken lg:hidden"
          >
            <Icon icon={SlidersHorizontal} className="size-5" strokeWidth={2.2} />
            {count > 0 ? (
              <span
                aria-hidden="true"
                data-filter-badge=""
                className="absolute -top-1 -right-1 grid h-5 min-w-5 place-items-center rounded-full bg-primary px-1 text-xs font-bold text-on-primary"
              >
                {count}
              </span>
            ) : null}
          </button>
        </div>
        {/* From 1024 px the controls sit in the card's row, as before (D-132). */}
        <div className="hidden lg:contents">
          <FilterControls
            params={params}
            isManager={isManager}
            names={names}
            noteId={noteId}
            stacked={false}
            onChange={onChange}
          />
        </div>
      </div>
      {sortNote !== null ? (
        <p id={noteId} className="hidden text-sm text-fg-muted lg:block">
          {sortNote}
        </p>
      ) : null}
      <Dialog
        open={open}
        title={FILTER_MESSAGES.title}
        placement="sheet"
        onCancel={() => {
          setOpen(false);
        }}
      >
        <div className="flex flex-col gap-4">
          <FilterControls
            params={params}
            isManager={isManager}
            names={names}
            noteId={sheetNoteId}
            stacked
            onChange={onChange}
          />
          {sortNote !== null ? (
            <p id={sheetNoteId} className="text-sm text-fg-muted">
              {sortNote}
            </p>
          ) : null}
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <Button
              variant="secondary"
              className="sm:w-auto"
              disabled={count === 0}
              onClick={() => {
                onChange(clearFilters(params));
              }}
            >
              {FILTER_MESSAGES.clear}
            </Button>
            <Button
              className="sm:w-auto"
              onClick={() => {
                setOpen(false);
              }}
            >
              {FILTER_MESSAGES.done}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
