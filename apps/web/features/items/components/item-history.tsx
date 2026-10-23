'use client';

import type { CompanyId } from '@pilotbin/shared';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { getDb } from '../../../lib/firebase/client';
import { formatDateTime } from '../../../lib/format/dates';
import { describeEntry, type Described } from '../../activity/describe-entry';
import { describeMovement } from '../history/describe-movement';
import {
  createHistoryPager,
  MAX_HISTORY_PAGES,
  HISTORY_PAGE_SIZE,
  type HistoryPager,
} from '../history/history-pager';
import { auditSource, movementSource, type HistoryItem } from '../history/history-sources';

export const HISTORY_MESSAGES = {
  loading: 'Loading history…',
  failed: "We couldn't load the history. Check your connection and try again.",
  moreFailed: "We couldn't load more of the history. Try again.",
  empty: 'No history yet.',
  capped: `Showing the latest ${String(HISTORY_PAGE_SIZE * MAX_HISTORY_PAGES)} entries.`,
} as const;

type Status = 'loading' | 'ready' | 'failed';

/** The sentence for one entry: the person in bold, then what happened. */
function sentence(item: HistoryItem, timeZone: string | null): Described {
  if (item.kind === 'movement') return describeMovement(item.movement);
  return describeEntry(item.entry, { inviteEmail: () => undefined, timeZone });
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
}: {
  companyId: CompanyId;
  itemId: string;
  isManager: boolean;
  timeZone: string | null;
  added: readonly HistoryItem[];
}) {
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
          {shown.map((item) => {
            const described = sentence(item, timeZone);
            return (
              <li
                key={item.key}
                data-entry-key={item.key}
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
                {item.kind === 'movement' && item.movement.note !== undefined ? (
                  // A text node: whatever it contains is shown, never interpreted (D-086).
                  <p className="break-words text-fg-muted">
                    <span className="font-medium">Note:</span> {item.movement.note}
                  </p>
                ) : null}
                <time dateTime={new Date(item.at).toISOString()} className="text-sm text-fg-muted">
                  {formatDateTime(item.at, timeZone)}
                </time>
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
    </section>
  );
}
