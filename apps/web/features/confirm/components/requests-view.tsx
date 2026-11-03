'use client';

import type { CompanyId, ConfirmRequestDoc } from '@pilotbin/shared';
import type { QueryDocumentSnapshot } from 'firebase/firestore';
import { ChevronLeft } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { newRequestId } from '../../../lib/ids';
import { companyHref } from '../../../lib/routes/company-href';
import { ConfirmDialog, type ConfirmRequest } from '../../members/components/confirm-dialog';
import { changesEntitlement } from '../../members/member-errors';
import { useMembers } from '../../members/queries/use-members';
import { useNotifications } from '../../notifications/notifications-context';
import { cancelConfirmRequest } from '../api/confirm-client';
import { requestsApi, type RequestEntry, type RequestItemEntry } from '../api/requests-page';
import { CONFIRM_MESSAGES, sendErrorText } from '../confirm-messages';
import { useAnswerMovements } from '../queries/use-answer-movements';
import {
  answerLine,
  audienceLine,
  dueLine,
  progressLine,
  requestStatus,
  sentLine,
  STATUS_LABELS,
  type RequestStatus,
} from '../request-lines';
import { useReadOnlyText } from '../../company/entitlement-context';

export const REQUESTS_MESSAGES = {
  failed: "We couldn't load the requests. Check your connection and try again.",
  denied: 'You no longer have permission to see this.',
  empty: 'No requests yet. Send a stock count request from a category, a location or an item.',
  missing: 'This request no longer exists.',
  end: "That's every request.",
  itemsEnd: "That's every item.",
} as const;

const PILL: Record<RequestStatus, string> = {
  open: 'bg-info-bg text-info-fg',
  overdue: 'bg-warning-bg text-warning-fg',
  done: 'bg-success-bg text-success-fg',
  cancelled: 'bg-disabled-bg text-fg-muted',
};

function Pill({ status }: { status: RequestStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-3 py-1 text-sm font-semibold whitespace-nowrap ${PILL[status]}`}
    >
      {STATUS_LABELS[status]}
    </span>
  );
}

const isDenied = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === 'permission-denied';

/**
 * The Requests tab on Activity (D-093, D-109), managers only: every request, newest first, 25 at
 * a time; one opens (`?request=`) to its items, 25 at a time, each with its answer or "Waiting",
 * and an open one can be cancelled (after a confirmation; answers already given stay). One-time
 * reads with Refresh, as the Activity log.
 */
export function RequestsView({
  companyId,
  requestId,
  timeZone,
  canWrite,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  requestId: string | null;
  timeZone: string | null;
  canWrite: boolean;
  onEntitlementChange: () => void;
}) {
  // Names for the "To:" lines (D-111): managers read the member list, removed members too.
  const members = useMembers(companyId);
  const names = useMemo(
    () =>
      members.state === 'ready'
        ? new Map([...members.active, ...members.removed].map((m) => [m.uid, m.displayName]))
        : null,
    [members],
  );
  // Answers so far are seen, on this device (D-121): the bell stops counting them.
  const markSeen = useNotifications()?.markRequestsSeen;
  useEffect(() => {
    markSeen?.();
  }, [markSeen]);
  return requestId === null ? (
    <RequestList companyId={companyId} timeZone={timeZone} names={names} />
  ) : (
    <RequestDetail
      key={requestId}
      companyId={companyId}
      requestId={requestId}
      timeZone={timeZone}
      canWrite={canWrite}
      names={names}
      onEntitlementChange={onEntitlementChange}
    />
  );
}

type Status = 'loading' | 'ready' | 'denied' | 'failed';

/** Pages of something, with "Load more", focus on the first new entry, and one announcement. */
function usePages<T extends { id: string }>(
  load: (after: QueryDocumentSnapshot | null) => Promise<{
    entries: T[];
    malformed: number;
    cursor: QueryDocumentSnapshot | null;
  }>,
) {
  const [status, setStatus] = useState<Status>('loading');
  const [entries, setEntries] = useState<T[]>([]);
  const [malformed, setMalformed] = useState(0);
  const [cursor, setCursor] = useState<QueryDocumentSnapshot | null>(null);
  const [more, setMore] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [announcement, setAnnouncement] = useState('');
  const generation = useRef(0);
  const focusId = useRef<string | null>(null);

  const first = useCallback(async () => {
    generation.current += 1;
    const mine = generation.current;
    setStatus('loading');
    setMore('idle');
    try {
      const page = await load(null);
      if (mine !== generation.current) return;
      setEntries(page.entries);
      setMalformed(page.malformed);
      setCursor(page.cursor);
      setStatus('ready');
      setAnnouncement(`Showing ${String(page.entries.length)}.`);
    } catch (error) {
      if (mine !== generation.current) return;
      setStatus(isDenied(error) ? 'denied' : 'failed');
    }
  }, [load]);

  useEffect(() => {
    void first();
  }, [first]);

  async function next() {
    if (cursor === null || more === 'loading') return;
    const mine = generation.current;
    setMore('loading');
    try {
      const page = await load(cursor);
      if (mine !== generation.current) return;
      setEntries((current) => [...current, ...page.entries]);
      setMalformed((n) => n + page.malformed);
      setCursor(page.cursor);
      focusId.current = page.entries[0]?.id ?? null;
      setAnnouncement(`Loaded ${String(page.entries.length)} more.`);
      setMore('idle');
    } catch {
      if (mine === generation.current) setMore('failed');
    }
  }

  return { status, entries, malformed, cursor, more, announcement, first, next, focusId };
}

/** After "Load more", the first entry that arrived takes focus. */
function useFocusArrived(
  list: React.RefObject<HTMLOListElement | null>,
  focusId: React.RefObject<string | null>,
  entries: unknown[],
) {
  useEffect(() => {
    if (focusId.current === null) return;
    const id = focusId.current;
    [...(list.current?.querySelectorAll<HTMLElement>('[data-entry-id]') ?? [])]
      .find((el) => el.dataset['entryId'] === id)
      ?.focus();
    focusId.current = null;
  }, [list, focusId, entries]);
}

function RequestList({
  companyId,
  timeZone,
  names,
}: {
  companyId: CompanyId;
  timeZone: string | null;
  names: ReadonlyMap<string, string> | null;
}) {
  const load = useCallback(
    (after: QueryDocumentSnapshot | null) => requestsApi.page(companyId, after),
    [companyId],
  );
  const pages = usePages<RequestEntry>(load);
  const listRef = useRef<HTMLOListElement>(null);
  useFocusArrived(listRef, pages.focusId, pages.entries);
  const now = Date.now();

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <Button
          variant="secondary"
          className="sm:w-auto"
          busy={pages.status === 'loading'}
          onClick={() => void pages.first()}
        >
          {pages.status === 'loading' ? 'Refreshing…' : 'Refresh'}
        </Button>
      </div>
      <p role="status" className="sr-only">
        {pages.announcement}
      </p>
      {pages.status === 'loading' && pages.entries.length === 0 ? (
        <p className="text-fg-muted">Loading requests…</p>
      ) : null}
      {pages.status === 'denied' ? (
        <FormAlert tone="error">{REQUESTS_MESSAGES.denied}</FormAlert>
      ) : null}
      {pages.status === 'failed' ? (
        <FormAlert tone="error">{REQUESTS_MESSAGES.failed}</FormAlert>
      ) : null}
      {pages.status === 'ready' && pages.entries.length === 0 ? (
        <p className="text-fg-muted">{REQUESTS_MESSAGES.empty}</p>
      ) : null}
      {pages.entries.length > 0 ? (
        <>
          <ol ref={listRef} aria-label="Requests, newest first" className="flex flex-col gap-2">
            {pages.entries.map(({ id, request }) => (
              <li
                key={id}
                data-entry-id={id}
                tabIndex={-1}
                className="flex flex-col gap-2 rounded-control border border-border bg-surface p-4"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Pill status={requestStatus(request, now)} />
                  <span className="text-sm text-fg-muted">{dueLine(request, now, timeZone)}</span>
                </div>
                <p className="break-words text-fg">{request.message}</p>
                <p className="text-sm font-medium break-words text-fg">
                  {audienceLine(request, names)}
                </p>
                <p className="text-sm text-fg-muted">
                  {progressLine(request)} · {sentLine(request, timeZone)}
                </p>
                <Link
                  href={companyHref(companyId, 'activity', { view: 'requests', request: id })}
                  className="inline-flex min-h-11 items-center self-start font-semibold text-link underline underline-offset-2"
                >
                  {request.itemCount === 1
                    ? 'View the item'
                    : `View ${String(request.itemCount)} items`}
                  <span className="sr-only">, {sentLine(request, timeZone)}</span>
                </Link>
              </li>
            ))}
          </ol>
          <Footer
            malformed={pages.malformed}
            more={pages.more}
            hasMore={pages.cursor !== null}
            end={REQUESTS_MESSAGES.end}
            label="Load older requests"
            onMore={() => void pages.next()}
          />
        </>
      ) : null}
    </div>
  );
}

function Footer({
  malformed,
  more,
  hasMore,
  end,
  label,
  onMore,
}: {
  malformed: number;
  more: 'idle' | 'loading' | 'failed';
  hasMore: boolean;
  end: string;
  label: string;
  onMore: () => void;
}) {
  return (
    <>
      {malformed > 0 ? (
        <p className="text-sm text-fg-muted">
          {malformed === 1
            ? "1 entry couldn't be shown."
            : `${String(malformed)} entries couldn't be shown.`}
        </p>
      ) : null}
      {more === 'failed' ? <FormAlert tone="error">{REQUESTS_MESSAGES.failed}</FormAlert> : null}
      {hasMore ? (
        <Button
          variant="secondary"
          className="sm:w-auto sm:self-start"
          busy={more === 'loading'}
          onClick={onMore}
        >
          {more === 'loading' ? 'Loading…' : label}
        </Button>
      ) : (
        <p className="text-sm text-fg-muted">{end}</p>
      )}
    </>
  );
}

function RequestDetail({
  companyId,
  requestId,
  timeZone,
  canWrite,
  names,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  requestId: string;
  timeZone: string | null;
  canWrite: boolean;
  names: ReadonlyMap<string, string> | null;
  onEntitlementChange: () => void;
}) {
  const readOnly = useReadOnlyText();
  const [request, setRequest] = useState<ConfirmRequestDoc | null | 'loading' | 'failed'>(
    'loading',
  );
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [notice, setNotice] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const whyId = useId();
  const loadItems = useCallback(
    (after: QueryDocumentSnapshot | null) => requestsApi.items(companyId, requestId, after),
    [companyId, requestId],
  );
  const items = usePages<RequestItemEntry>(loadItems);
  const answers = useAnswerMovements(companyId, items.entries);
  const listRef = useRef<HTMLOListElement>(null);
  useFocusArrived(listRef, items.focusId, items.entries);

  const loadRequest = useCallback(async () => {
    try {
      setRequest(await requestsApi.request(companyId, requestId));
    } catch {
      setRequest('failed');
    }
  }, [companyId, requestId]);

  useEffect(() => {
    void loadRequest();
  }, [loadRequest]);

  useEffect(() => {
    if (notice !== null) noticeRef.current?.focus();
  }, [notice]);

  function askCancel(current: ConfirmRequestDoc) {
    setConfirm({
      title: 'Cancel this request?',
      body:
        current.remaining === 1
          ? 'The 1 item not answered yet stops waiting. Answers already given stay.'
          : `The ${String(current.remaining)} items not answered yet stop waiting. Answers already given stay.`,
      confirmLabel: 'Cancel request',
      busyLabel: 'Cancelling…',
      run: async () => {
        setNotice(null);
        try {
          await cancelConfirmRequest(companyId, newRequestId(), requestId);
          setNotice({ tone: 'success', text: CONFIRM_MESSAGES.cancelled });
          await loadRequest();
          void items.first();
        } catch (error) {
          if (changesEntitlement(error)) onEntitlementChange();
          setNotice({ tone: 'error', text: sendErrorText(error, '', null) });
        }
      },
    });
  }

  const back = (
    <Link
      href={companyHref(companyId, 'activity', { view: 'requests' })}
      className="inline-flex min-h-11 items-center gap-1 self-start font-medium text-link underline underline-offset-2"
    >
      <Icon icon={ChevronLeft} />
      All requests
    </Link>
  );

  if (request === 'loading') {
    return (
      <div className="flex flex-col gap-4">
        {back}
        <p role="status" className="text-fg-muted">
          Loading the request…
        </p>
      </div>
    );
  }
  if (request === 'failed' || request === null) {
    return (
      <div className="flex flex-col gap-4">
        {back}
        <FormAlert tone={request === null ? 'info' : 'error'}>
          {request === null ? REQUESTS_MESSAGES.missing : REQUESTS_MESSAGES.failed}
        </FormAlert>
      </div>
    );
  }

  const now = Date.now();
  const cancelled = request.status === 'cancelled';
  return (
    <div className="flex flex-col gap-4">
      {back}
      <section
        aria-labelledby={`${whyId}-heading`}
        className="flex flex-col gap-3 rounded-card border border-border bg-surface p-5"
      >
        <h2 id={`${whyId}-heading`} className="text-xl font-bold text-fg">
          Request
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <Pill status={requestStatus(request, now)} />
          <span className="text-sm text-fg-muted">{dueLine(request, now, timeZone)}</span>
        </div>
        <p className="break-words text-fg">{request.message}</p>
        <p className="text-sm font-medium break-words text-fg">{audienceLine(request, names)}</p>
        <p className="text-sm text-fg-muted">
          {progressLine(request)} · {sentLine(request, timeZone)}
        </p>
        {request.status === 'open' ? (
          canWrite ? (
            <Button
              variant="secondary"
              className="sm:w-auto sm:self-start"
              onClick={() => {
                askCancel(request);
              }}
            >
              Cancel request
            </Button>
          ) : (
            <div className="flex flex-col gap-1">
              <Button
                variant="secondary"
                className="sm:w-auto sm:self-start"
                disabled
                aria-describedby={`${whyId}-why`}
              >
                Cancel request
              </Button>
              <p id={`${whyId}-why`} className="text-sm text-fg-muted">
                {readOnly('requests')}
              </p>
            </div>
          )
        ) : null}
      </section>
      {notice !== null ? (
        <FormAlert ref={noticeRef} tone={notice.tone}>
          {notice.text}
        </FormAlert>
      ) : null}
      <p role="status" className="sr-only">
        {items.announcement}
      </p>
      {items.status === 'loading' && items.entries.length === 0 ? (
        <p className="text-fg-muted">Loading the items…</p>
      ) : null}
      {items.status === 'failed' || items.status === 'denied' ? (
        <FormAlert tone="error">
          {items.status === 'denied' ? REQUESTS_MESSAGES.denied : REQUESTS_MESSAGES.failed}
        </FormAlert>
      ) : null}
      {items.entries.length > 0 ? (
        <>
          <ol ref={listRef} aria-label="Items in this request" className="flex flex-col gap-2">
            {items.entries.map(({ id, item }) => (
              <li
                key={id}
                data-entry-id={id}
                tabIndex={-1}
                className="flex flex-col gap-1 rounded-control border border-border bg-surface p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
              >
                <span className="font-semibold break-words text-fg">{item.itemName}</span>
                <span
                  className={`flex flex-col gap-0.5 text-sm break-words sm:text-right ${item.status === 'answered' ? 'text-fg' : 'text-fg-muted'}`}
                >
                  <span>
                    {answerLine(
                      item,
                      item.movementId === undefined ? undefined : answers.get(item.movementId),
                      cancelled,
                      timeZone,
                    )}
                  </span>
                  {/* The note, read from the answer's movement and shown as text (D-086, D-121). */}
                  {item.movementId !== undefined &&
                  answers.get(item.movementId)?.note !== undefined ? (
                    <span className="text-fg-muted">
                      Note: {answers.get(item.movementId)?.note}
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ol>
          <Footer
            malformed={items.malformed}
            more={items.more}
            hasMore={items.cursor !== null}
            end={REQUESTS_MESSAGES.itemsEnd}
            label="Load more items"
            onMore={() => void items.next()}
          />
        </>
      ) : null}
      <ConfirmDialog
        request={confirm}
        onClose={() => {
          setConfirm(null);
        }}
      />
    </div>
  );
}
