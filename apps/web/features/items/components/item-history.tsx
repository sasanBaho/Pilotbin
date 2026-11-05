'use client';

import {
  formatQuantity,
  initialMovementId,
  type CompanyId,
  type CorrectMovementResult,
} from '@pilotbin/shared';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { getDb } from '../../../lib/firebase/client';
import { formatTime } from '../../../lib/format/dates';
import { describeEntry, type Described } from '../../activity/describe-entry';
import { CORRECT_MESSAGES, isCorrectable } from '../correct-movement';
import { restockStepText } from '../../restock/restock-messages';
import { describeMovement, stockLine } from '../history/describe-movement';
import { groupByDay, matchesFilter } from '../history/history-days';
import {
  createHistoryPager,
  MAX_HISTORY_PAGES,
  HISTORY_PAGE_SIZE,
  type HistoryPager,
} from '../history/history-pager';
import {
  ALL_HISTORY,
  historySources,
  type HistoryChip,
  type HistoryFilter,
  type HistoryItem,
} from '../history/history-sources';
import { changeChip, initials } from '../../dashboard/components/recent-activity';
import { CorrectDialog, type CorrectTarget } from './correct-dialog';
import { HistoryFilters, rangeInstants, type DayRange } from './history-filters';

export const HISTORY_MESSAGES = {
  loading: 'Loading history…',
  failed: "We couldn't load the history. Check your connection and try again.",
  moreFailed: "We couldn't load more of the history. Try again.",
  empty: 'No history yet.',
  emptyFiltered: 'Nothing matches these filters.',
  capped: `Showing the latest ${String(HISTORY_PAGE_SIZE * MAX_HISTORY_PAGES)} entries. Narrow the dates to see older ones.`,
} as const;

/** "Showing 25 entries." after a filter change, so the change is heard (D-100). */
const showing = (count: number, more: boolean) =>
  `Showing ${String(count)} ${count === 1 ? 'entry' : 'entries'}${more ? ', more available' : ''}.`;

/** The company's zone, or this device's while the company's is still loading. */
const zoneOf = (timeZone: string | null) =>
  timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

type Status = 'loading' | 'ready' | 'failed';

/** The sentence for one entry: the person in bold, then what happened. */
/**
 * An import movement that created the item: written in the same transaction, so at the item's
 * own `createdAt`, from 0 (the owner's staging test: "set the starting stock … by import").
 */
function startsItem(item: HistoryItem, createdAtMs: number | undefined): boolean {
  return (
    item.kind === 'movement' &&
    item.movement.source.type === 'import' &&
    item.movement.previousQuantity === 0 &&
    createdAtMs !== undefined &&
    item.at === createdAtMs
  );
}

function sentence(
  item: HistoryItem,
  timeZone: string | null,
  targets: ReadonlyMap<string, CorrectTarget>,
  createdAtMs?: number,
): Described {
  if (item.kind === 'restock') {
    // A restock step (D-137): who did it, then what, in Restock's words; never a note.
    const amount = (quantity: number) => `${formatQuantity(quantity, item.precision)} ${item.unit}`;
    return { actor: item.step.actorName, text: restockStepText(item.step, amount) };
  }
  if (item.kind === 'movement') {
    const ref = item.movement.correctsMovementId;
    return describeMovement(item.movement, {
      original: ref === undefined ? undefined : targets.get(ref),
      timeZone,
      startsItem: startsItem(item, createdAtMs),
    });
  }
  // Beside the item's stock lines: an import's sentence leaves the quantity to its movement.
  return describeEntry(item.entry, {
    inviteEmail: () => undefined,
    timeZone,
    movementsShown: true,
  });
}

/**
 * What each entry would correct (D-091): a movement, itself; a manager's "added the item" entry,
 * the item's initial movement (managers see the audit entry in its place), rebuilt from the
 * entry's recorded starting quantity.
 */
function correctionTargets(shown: readonly HistoryItem[], itemId: string) {
  const targets = new Map<string, CorrectTarget>();
  const entryTarget = new Map<string, string>();
  for (const e of shown) {
    if (e.kind === 'movement') {
      targets.set(e.id, { id: e.id, at: e.at, movement: e.movement });
      entryTarget.set(e.key, e.id);
      continue;
    }
    // A restock step is never corrected here (D-137).
    if (e.kind !== 'audit') continue;
    const quantity = e.entry.metadata['quantity'];
    const unit = e.entry.metadata['unit'];
    const name = e.entry.metadata['name'];
    if (e.entry.action !== 'item.created' || typeof quantity !== 'number') continue;
    const id = initialMovementId(itemId);
    targets.set(id, {
      id,
      at: e.at,
      movement: {
        itemId,
        itemName: typeof name === 'string' ? name : '',
        unit: typeof unit === 'string' ? unit : '',
        previousQuantity: 0,
        newQuantity: quantity,
        delta: quantity,
        source: { type: 'initial' },
        performedBy: e.entry.actorUid ?? '',
        performedByName: e.entry.actorName ?? '',
        requestId: e.entry.requestId,
        createdAt: e.entry.createdAt,
      },
    });
    entryTarget.set(e.key, id);
  }
  return { targets, entryTarget };
}

/**
 * An item's History (D-083, D-085, D-100): one timeline, newest first, under day headings in the
 * company's time zone. Managers see the item's audit entries and its stock movements (the initial
 * movement left out under All: "added the item" says it); employees see movements only, and the
 * audit log is never queried for them. Filters (chips, Only mine, Dates) narrow the queries
 * themselves and start a fresh list. 25 at a time with "Load more" (focus moves to the first new
 * entry, and the count is announced), at most 8 pages per filter. Each stock row has a stock
 * line ("−3 → 12 box") and its note. One-time reads, no listener; `added` are movements made on
 * this page, shown first without a read when they match the filter.
 */
export function ItemHistory({
  companyId,
  itemId,
  uid,
  isManager,
  timeZone,
  added,
  canCorrect = false,
  item,
  onCorrected,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  itemId: string;
  /** The signed-in person, for "Only mine". */
  uid: string;
  isManager: boolean;
  timeZone: string | null;
  added: readonly HistoryItem[];
  /** A manager in a company with full access, on an active item (D-091). */
  canCorrect?: boolean;
  item?: {
    name: string;
    unit: string;
    precision: number;
    quantity: number;
    /** When the item was made: an import movement then is its starting stock. */
    createdAtMs?: number;
  };
  onCorrected?: (result: CorrectMovementResult, target: CorrectTarget, note: string) => void;
  onEntitlementChange?: () => void;
}) {
  const [correcting, setCorrecting] = useState<CorrectTarget | null>(null);
  const [correctNotice, setCorrectNotice] = useState('');
  const [status, setStatus] = useState<Status>('loading');
  const [entries, setEntries] = useState<HistoryItem[]>([]);
  const [more, setMore] = useState(false);
  const [capped, setCapped] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const pager = useRef<HistoryPager<HistoryItem> | null>(null);
  const generation = useRef(0);
  const focusKey = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState<HistoryFilter>(ALL_HISTORY);
  const [dayRange, setDayRange] = useState<DayRange | null>(null);
  const zone = zoneOf(timeZone);
  /** Whether the list was reloaded by a filter change (then its count is announced). */
  const filtered = useRef(false);

  const loadFirst = useCallback(async () => {
    generation.current += 1;
    const mine = generation.current;
    pager.current = createHistoryPager(
      historySources(getDb(), companyId, itemId, isManager, filter),
    );
    setStatus('loading');
    try {
      const page = await pager.current.next();
      if (mine !== generation.current) return;
      setEntries(page.entries);
      setMore(page.more);
      setCapped(page.capped);
      setStatus('ready');
      if (filtered.current) setAnnouncement(showing(page.entries.length, page.more));
    } catch {
      if (mine === generation.current) setStatus('failed');
    }
  }, [companyId, itemId, isManager, filter]);

  const change = (next: Partial<HistoryFilter>) => {
    filtered.current = true;
    setMoreFailed(false);
    setFilter((current) => ({ ...current, ...next }));
  };

  useEffect(() => {
    void loadFirst();
  }, [loadFirst]);

  async function loadMore() {
    if (pager.current === null || loadingMore) return;
    const mine = generation.current;
    setLoadingMore(true);
    setMoreFailed(false);
    try {
      const page = await pager.current.next();
      if (mine !== generation.current) return;
      setEntries((current) => [...current, ...page.entries]);
      setMore(page.more);
      setCapped(page.capped);
      focusKey.current = page.entries[0]?.key ?? null;
      setAnnouncement(
        `Loaded ${String(page.entries.length)} older ${page.entries.length === 1 ? 'entry' : 'entries'}.`,
      );
    } catch {
      if (mine === generation.current) setMoreFailed(true);
    } finally {
      if (mine === generation.current) setLoadingMore(false);
    }
  }

  // After "Load more", focus the first entry that arrived.
  useEffect(() => {
    if (focusKey.current === null) return;
    const key = focusKey.current;
    [...(listRef.current?.querySelectorAll<HTMLElement>('[data-entry-key]') ?? [])]
      .find((li) => li.dataset['entryKey'] === key)
      ?.focus();
    focusKey.current = null;
  }, [entries]);

  const known = new Set(entries.map((e) => e.key));
  const shown = [...added.filter((a) => !known.has(a.key) && matchesFilter(a, filter)), ...entries];
  const isFiltered = filter.chip !== 'all' || filter.mine !== null || filter.range !== null;
  const { targets, entryTarget } = correctionTargets(shown, itemId);
  const corrected = new Set(
    shown.flatMap((e) =>
      e.kind === 'movement' && e.movement.correctsMovementId !== undefined
        ? [e.movement.correctsMovementId]
        : [],
    ),
  );

  return (
    // D-129: the heading above a white card, as on Home; the rows read like Recent activity.
    <section aria-labelledby="history-heading" className="flex flex-col gap-3">
      <h2 id="history-heading" className="text-lg font-extrabold tracking-tight text-fg">
        History
      </h2>
      <div className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4 shadow-sm">
        <HistoryFilters
          isManager={isManager}
          filter={filter}
          dayRange={dayRange}
          timeZone={zone}
          onChip={(chip: HistoryChip) => {
            change({ chip });
          }}
          onMine={(on) => {
            change({ mine: on ? uid : null });
          }}
          onRange={(range) => {
            setDayRange(range);
            change({ range: range === null ? null : rangeInstants(range, zone) });
          }}
        />
        <p role="status" className="sr-only">
          {status === 'loading' ? HISTORY_MESSAGES.loading : announcement}
        </p>
        {correctNotice !== '' ? (
          // Seen here, heard through the status line above (one live region).
          <p className="rounded-control border-l-4 border-current bg-success-bg px-4 py-3 text-base text-success-fg">
            {correctNotice}
          </p>
        ) : null}
        {status === 'loading' ? (
          <ul aria-hidden="true" className="flex flex-col gap-3">
            {[0, 1, 2].map((i) => (
              <li key={i} className="flex flex-col gap-2">
                <span className="h-4 w-3/4 rounded bg-surface-sunken" />
                <span className="h-3 w-1/3 rounded bg-surface-sunken" />
              </li>
            ))}
          </ul>
        ) : null}
        {status === 'failed' ? (
          <div className="flex flex-col gap-3">
            <FormAlert tone="error">{HISTORY_MESSAGES.failed}</FormAlert>
            <Button
              variant="secondary"
              className="sm:w-auto sm:self-start"
              onClick={() => void loadFirst()}
            >
              Try again
            </Button>
          </div>
        ) : null}
        {status === 'ready' && shown.length === 0 ? (
          isFiltered ? (
            <div className="flex flex-col items-start gap-2">
              <p className="text-fg-muted">{HISTORY_MESSAGES.emptyFiltered}</p>
              <Button
                variant="secondary"
                className="sm:w-auto"
                onClick={() => {
                  setDayRange(null);
                  filtered.current = true;
                  setFilter(ALL_HISTORY);
                }}
              >
                Clear filters
              </Button>
            </div>
          ) : (
            <p className="text-fg-muted">{HISTORY_MESSAGES.empty}</p>
          )
        ) : null}
        {status === 'ready' && shown.length > 0 ? (
          <div ref={listRef} className="flex flex-col gap-4">
            {groupByDay(shown, zone, Date.now()).map((group) => (
              <section
                key={group.key}
                aria-labelledby={`day-${group.key}`}
                className="flex flex-col"
              >
                <h3
                  id={`day-${group.key}`}
                  className="border-b border-border pb-1.5 text-sm font-extrabold text-fg-muted"
                >
                  {group.label}
                </h3>
                <ol className="flex flex-col">
                  {group.entries.map((entry) => {
                    const described = sentence(entry, timeZone, targets, item?.createdAtMs);
                    const targetId = entryTarget.get(entry.key);
                    const target = targetId === undefined ? undefined : targets.get(targetId);
                    const isCorrected = targetId !== undefined && corrected.has(targetId);
                    const offerCorrect =
                      canCorrect &&
                      target !== undefined &&
                      isCorrectable(target.movement) &&
                      !isCorrected;
                    return (
                      <li
                        key={entry.key}
                        data-entry-key={entry.key}
                        tabIndex={-1}
                        className="flex items-start gap-3 border-b border-border py-3 last:border-b-0"
                      >
                        <span
                          aria-hidden="true"
                          className="mt-0.5 grid size-9 flex-none place-items-center rounded-full bg-tint text-xs font-extrabold text-tint-fg"
                        >
                          {initials(described.actor ?? '')}
                        </span>
                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                          <p className="break-words text-fg">
                            {described.actor === undefined ? null : (
                              <strong className="font-semibold">{described.actor} </strong>
                            )}
                            {described.text}
                            {described.by === undefined ? null : (
                              <span className="text-fg-muted"> · by {described.by}</span>
                            )}
                          </p>
                          {entry.kind === 'movement' ? (
                            <p className="text-sm text-fg-muted tabular-nums">
                              {stockLine(entry.movement, {
                                startsItem: startsItem(entry, item?.createdAtMs),
                              })}
                            </p>
                          ) : null}
                          {entry.kind === 'movement' && entry.movement.note !== undefined ? (
                            // A text node: whatever it contains is shown, never interpreted (D-086).
                            <p className="break-words text-fg-muted">
                              <span className="font-medium">Note:</span> {entry.movement.note}
                            </p>
                          ) : null}
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <time
                              dateTime={new Date(entry.at).toISOString()}
                              className="text-sm text-fg-muted"
                            >
                              {formatTime(entry.at, zone)}
                            </time>
                            {isCorrected ? (
                              <span className="rounded-full bg-surface-sunken px-2 py-0.5 text-sm font-medium text-fg">
                                Corrected
                              </span>
                            ) : null}
                            {offerCorrect ? (
                              <button
                                type="button"
                                className="min-h-11 text-sm font-medium text-link underline underline-offset-2"
                                aria-label={`Correct: ${described.actor ?? ''} ${described.text}`.trim()}
                                onClick={() => {
                                  setCorrectNotice('');
                                  setCorrecting(target);
                                }}
                              >
                                Correct
                              </button>
                            ) : null}
                          </div>
                        </div>
                        {entry.kind === 'movement' ? (
                          // The change again, as on Home; the line above says it in words.
                          <span
                            aria-hidden="true"
                            className={`flex-none rounded-full px-2.5 py-0.5 text-sm font-extrabold tabular-nums ${changeChip(entry.movement).className}`}
                          >
                            {changeChip(entry.movement).text}
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                </ol>
              </section>
            ))}
          </div>
        ) : null}
        {moreFailed ? <FormAlert tone="error">{HISTORY_MESSAGES.moreFailed}</FormAlert> : null}
        {status === 'ready' && more ? (
          <Button
            variant="secondary"
            className="sm:w-auto sm:self-start"
            busy={loadingMore}
            onClick={() => void loadMore()}
          >
            {loadingMore ? 'Loading…' : 'Load more'}
          </Button>
        ) : null}
        {status === 'ready' && capped ? (
          <p className="text-sm text-fg-muted">{HISTORY_MESSAGES.capped}</p>
        ) : null}
      </div>
      {item !== undefined && onCorrected !== undefined ? (
        <CorrectDialog
          companyId={companyId}
          target={correcting}
          item={item}
          timeZone={timeZone}
          onClose={() => {
            setCorrecting(null);
          }}
          onDone={(result, target, note) => {
            setCorrecting(null);
            const text = CORRECT_MESSAGES.saved(
              `${formatQuantity(result.quantity, item.precision)} ${item.unit}`,
            );
            setCorrectNotice(text);
            setAnnouncement(text);
            onCorrected(result, target, note);
          }}
          onEntitlementChange={onEntitlementChange ?? (() => undefined)}
        />
      ) : null}
    </section>
  );
}
