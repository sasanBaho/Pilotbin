'use client';

import { addDays, zonedDayKey, zonedDayStart } from '@pilotbin/shared';
import { CalendarDays, X } from 'lucide-react';
import { useState, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { Icon } from '../../../components/ui/icons';
import { Switch } from '../../../components/ui/switch';
import { TextField } from '../../../components/ui/text-field';
import { chipsFor, type HistoryChip, type HistoryFilter } from '../history/history-sources';

export const CHIP_LABELS: Record<HistoryChip, string> = {
  all: 'All',
  stock: 'Stock changes',
  restock: 'Restock',
  edits: 'Edits',
  photos: 'Photos',
  corrections: 'Corrections',
};

export const DATES_MESSAGES = {
  required: 'Choose a date.',
  order: 'The end date is before the start date.',
} as const;

/** A company-calendar range kept as day keys, for the form and the chip. */
export interface DayRange {
  from: string;
  to: string;
}

/** The instants a day range covers in the zone: from its first day's start to the day after. */
export function rangeInstants(range: DayRange, timeZone: string) {
  return {
    from: zonedDayStart(range.from, timeZone),
    to: zonedDayStart(addDays(range.to, 1), timeZone),
  };
}

/** "1 Oct – 15 Oct", or with years when the range isn't all in this year. */
export function rangeLabel(range: DayRange, thisYear: string): string {
  const day = (key: string, withYear: boolean) =>
    new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'short',
      ...(withYear ? { year: 'numeric' } : {}),
      timeZone: 'UTC',
    }).format(new Date(`${key}T00:00:00Z`));
  const withYear = !range.from.startsWith(thisYear) || !range.to.startsWith(thisYear);
  return range.from === range.to
    ? day(range.from, withYear)
    : `${day(range.from, withYear)} – ${day(range.to, withYear)}`;
}

/**
 * History's filters (D-100): one chip at a time (toggle buttons, `aria-pressed`), in a strip
 * that scrolls sideways on its own on a phone; "Only mine"; and Dates, a sheet on phones and a
 * dialog on desktop with From and To (company days, both included), prefilled with the last 30
 * days. An active range shows as a chip that removes it. Edits and Photos are offered to
 * managers only.
 */
export function HistoryFilters({
  isManager,
  filter,
  dayRange,
  timeZone,
  onChip,
  onMine,
  onRange,
}: {
  isManager: boolean;
  filter: HistoryFilter;
  dayRange: DayRange | null;
  timeZone: string;
  onChip: (chip: HistoryChip) => void;
  onMine: (mine: boolean) => void;
  onRange: (range: DayRange | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const today = zonedDayKey(Date.now(), timeZone);
  const [from, setFrom] = useState(dayRange?.from ?? addDays(today, -29));
  const [to, setTo] = useState(dayRange?.to ?? today);
  const [error, setError] = useState<{ from?: string; to?: string }>({});

  function apply(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const found: { from?: string; to?: string } = {};
    if (from === '') found.from = DATES_MESSAGES.required;
    if (to === '') found.to = DATES_MESSAGES.required;
    if (from !== '' && to !== '' && to < from) found.to = DATES_MESSAGES.order;
    setError(found);
    if (found.from !== undefined || found.to !== undefined) return;
    setOpen(false);
    onRange({ from, to });
  }

  return (
    <div className="flex flex-col gap-2">
      <div
        role="group"
        aria-label="Show"
        // They wrap, never scroll out of sight (the owner's 6b review: "Correct…" was cut off).
        className="flex flex-wrap gap-2"
      >
        {chipsFor(isManager).map((chip) => {
          const on = filter.chip === chip;
          return (
            <button
              key={chip}
              type="button"
              aria-pressed={on}
              onClick={() => {
                if (!on) onChip(chip);
              }}
              className={`min-h-11 flex-none rounded-full border px-4 text-sm font-semibold whitespace-nowrap ${
                on
                  ? 'border-primary bg-primary text-on-primary'
                  : 'border-border-strong bg-surface text-fg hover:bg-surface-sunken'
              }`}
            >
              {CHIP_LABELS[chip]}
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Switch
          label="Only mine"
          checked={filter.mine !== null}
          onChange={(checked) => {
            onMine(checked);
          }}
        />
        {dayRange === null ? (
          <button
            type="button"
            onClick={() => {
              setError({});
              setOpen(true);
            }}
            className="inline-flex min-h-11 items-center gap-1.5 px-1 text-sm font-semibold text-link"
          >
            <Icon icon={CalendarDays} className="size-4" />
            Dates
          </button>
        ) : (
          <span className="inline-flex min-h-11 items-center gap-1 rounded-full border border-primary bg-tint pl-3 text-sm font-semibold text-tint-fg">
            <button
              type="button"
              aria-label={`Dates: ${rangeLabel(dayRange, today.slice(0, 4))}. Change`}
              onClick={() => {
                setError({});
                setOpen(true);
              }}
              className="min-h-11"
            >
              {rangeLabel(dayRange, today.slice(0, 4))}
            </button>
            <button
              type="button"
              aria-label="Remove the date range"
              onClick={() => {
                onRange(null);
              }}
              className="grid size-11 place-items-center rounded-full"
            >
              <Icon icon={X} className="size-4" />
            </button>
          </span>
        )}
      </div>
      <Dialog
        open={open}
        title="Dates"
        placement="sheet"
        onCancel={() => {
          setOpen(false);
        }}
      >
        <form noValidate className="flex flex-col gap-4" onSubmit={apply}>
          <p className="text-sm text-fg-muted">Both days are included.</p>
          <TextField
            label="From"
            type="date"
            value={from}
            max={today}
            error={error.from}
            onChange={(event) => {
              setFrom(event.target.value);
            }}
          />
          <TextField
            label="To"
            type="date"
            value={to}
            max={today}
            error={error.to}
            onChange={(event) => {
              setTo(event.target.value);
            }}
          />
          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            <Button type="submit" className="sm:w-auto">
              Show these dates
            </Button>
            <Button
              variant="secondary"
              className="sm:w-auto"
              onClick={() => {
                setOpen(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
