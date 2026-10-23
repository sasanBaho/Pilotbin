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
import { formatDateTime } from '../../../lib/format/dates';
import { describeEntry, type Described } from '../../activity/describe-entry';
import { CORRECT_MESSAGES, isCorrectable } from '../correct-movement';
import { describeMovement } from '../history/describe-movement';
import {
  createHistoryPager,
  MAX_HISTORY_PAGES,
  HISTORY_PAGE_SIZE,
  type HistoryPager,
} from '../history/history-pager';
import { auditSource, movementSource, type HistoryItem } from '../history/history-sources';
import { CorrectDialog, type CorrectTarget } from './correct-dialog';

export const HISTORY_MESSAGES = {
  loading: 'Loading history…',
  failed: "We couldn't load the history. Check your connection and try again.",
  moreFailed: "We couldn't load more of the history. Try again.",
  empty: 'No history yet.',
  capped: `Showing the latest ${String(HISTORY_PAGE_SIZE * MAX_HISTORY_PAGES)} entries.`,
} as const;

type Status = 'loading' | 'ready' | 'failed';

/** The sentence for one entry: the person in bold, then what happened. */
function sentence(
  item: HistoryItem,
  timeZone: string | null,
  targets: ReadonlyMap<string, CorrectTarget>,
): Described {
  if (item.kind === 'movement') {
    const ref = item.movement.correctsMovementId;
    return describeMovement(item.movement, {
      original: ref === undefined ? undefined : targets.get(ref),
      timeZone,
    });
  }
  return describeEntry(item.entry, { inviteEmail: () => undefined, timeZone });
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
 * An item's History (D-083, D-085): one timeline, newest first, with the date and time under
 * each entry. Managers see the item's audit entries and its stock movements (the initial
 * movement left out: "added the item" says it); employees see movements only, and the audit log
 * is never queried for them. 25 at a time with "Load more" (focus moves to the first new entry,
 * and the count is announced), at most 8 pages. One-time reads, no listener; `added` are
 * movements made on this page, shown first without a read.
 */
export function ItemHistory({
  companyId,
  itemId,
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
  isManager: boolean;
  timeZone: string | null;
  added: readonly HistoryItem[];
  /** A manager in a company with full access, on an active item (D-091). */
  canCorrect?: boolean;
  item?: { name: string; unit: string; precision: number; quantity: number };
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
  const listRef = useRef<HTMLOListElement>(null);

  const loadFirst = useCallback(async () => {
    generation.current += 1;
    const mine = generation.current;
    const db = getDb();
    pager.current = createHistoryPager(
      isManager
        ? [
            auditSource(db, companyId, itemId),
            movementSource(db, companyId, itemId, { skipInitial: true }),
          ]
        : [movementSource(db, companyId, itemId, { skipInitial: false })],
    );
    setStatus('loading');
    try {
      const page = await pager.current.next();
      if (mine !== generation.current) return;
      setEntries(page.entries);
      setMore(page.more);
      setCapped(page.capped);
      setStatus('ready');
    } catch {
      if (mine === generation.current) setStatus('failed');
    }
  }, [companyId, itemId, isManager]);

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
  const shown = [...added.filter((a) => !known.has(a.key)), ...entries];
  const { targets, entryTarget } = correctionTargets(shown, itemId);
  const corrected = new Set(
    shown.flatMap((e) =>
      e.kind === 'movement' && e.movement.correctsMovementId !== undefined
        ? [e.movement.correctsMovementId]
        : [],
    ),
  );

  return (
    <section
      aria-labelledby="history-heading"
      className="flex flex-col gap-3 rounded-card border border-border bg-surface p-5"
    >
      <h2 id="history-heading" className="text-xl font-bold text-fg">
        History
      </h2>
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
        <p className="text-fg-muted">{HISTORY_MESSAGES.empty}</p>
      ) : null}
      {status === 'ready' && shown.length > 0 ? (
        <ol ref={listRef} aria-label="History, newest first" className="flex flex-col">
          {shown.map((entry) => {
            const described = sentence(entry, timeZone, targets);
            const targetId = entryTarget.get(entry.key);
            const target = targetId === undefined ? undefined : targets.get(targetId);
            const isCorrected = targetId !== undefined && corrected.has(targetId);
            const offerCorrect =
              canCorrect && target !== undefined && isCorrectable(target.movement) && !isCorrected;
            return (
              <li
                key={entry.key}
                data-entry-key={entry.key}
                tabIndex={-1}
                className="flex flex-col gap-1 border-b border-border py-3 first:pt-0 last:border-b-0 last:pb-0"
              >
                <p className="break-words text-fg">
                  {described.actor === undefined ? null : (
                    <strong className="font-semibold">{described.actor} </strong>
                  )}
                  {described.text}
                  {described.by === undefined ? null : (
                    <span className="text-fg-muted"> · by {described.by}</span>
                  )}
                </p>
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
                    {formatDateTime(entry.at, timeZone)}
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
              </li>
            );
          })}
        </ol>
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
