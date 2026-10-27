'use client';

import type { CompanyId, ConfirmRequestDoc } from '@pilotbin/shared';
import type { QueryDocumentSnapshot } from 'firebase/firestore';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { PageHeader } from '../../../components/ui/page-header';
import { companyHref } from '../../../lib/routes/company-href';
import { useAuth } from '../../auth/auth-provider';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { memberRequestsApi } from '../api/member-requests';
import { requestsApi, type RequestItemEntry } from '../api/requests-page';
import { askedBy, itemsToConfirmText, memberDueLine, type RequestEntry } from '../member-lines';
import { itemLine } from '../request-lines';

export const TO_CONFIRM_MESSAGES = {
  empty: 'Nothing to confirm right now.',
  failed: "We couldn't load the requests. Check your connection and try again.",
  denied: 'You no longer have permission to see this.',
  missing: 'This request is closed, or no longer exists.',
  itemsFailed: "We couldn't load its items. Try again.",
} as const;

const isDenied = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === 'permission-denied';

/**
 * /c/items/confirm/ (D-093, D-109, D-111): the open requests meant for this member, reached from
 * the "N items to confirm" banner. Two queries (everyone, and their uid), merged by request ID,
 * soonest due first; each with who asked, when it's due (Overdue in words), how many items are
 * left and the message. One opens (`&request=`) to its items, each a link to the item, where an
 * Update or Confirm answers it. Nothing here comes from a request they can't read.
 */
export function ToConfirmView() {
  const { companyId } = useActiveCompany();
  const requestId = useSearchParams().get('request');
  const header = useCompanyHeader(companyId);
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-5">
      <Link
        href={
          requestId === null ? companyHref(companyId, 'items') : companyHref(companyId, 'toConfirm')
        }
        className="inline-flex min-h-11 items-center gap-1 self-start font-medium text-link underline underline-offset-2"
      >
        <Icon icon={ChevronLeft} />
        {requestId === null ? 'All items' : 'All requests'}
      </Link>
      <PageHeader section="items" title="To confirm" />
      {requestId === null ? (
        <RequestList companyId={companyId} timeZone={header.timeZone} />
      ) : (
        <RequestItems key={requestId} companyId={companyId} requestId={requestId} />
      )}
    </main>
  );
}

function RequestList({ companyId, timeZone }: { companyId: CompanyId; timeZone: string | null }) {
  const auth = useAuth();
  const uid = auth.status === 'signed_in' ? auth.user.uid : null;
  const [state, setState] = useState<
    | { status: 'loading' }
    | { status: 'ready'; entries: RequestEntry[] }
    | { status: 'failed' | 'denied' }
  >({ status: 'loading' });

  useEffect(() => {
    if (uid === null) return undefined;
    let current = true;
    memberRequestsApi
      .openRequests(companyId, uid)
      .then((entries) => {
        if (current) setState({ status: 'ready', entries });
      })
      .catch((error: unknown) => {
        if (current) setState({ status: isDenied(error) ? 'denied' : 'failed' });
      });
    return () => {
      current = false;
    };
  }, [companyId, uid]);

  if (state.status === 'loading') {
    return (
      <p role="status" className="text-fg-muted">
        Loading requests…
      </p>
    );
  }
  if (state.status !== 'ready') {
    return (
      <FormAlert tone="error">
        {state.status === 'denied' ? TO_CONFIRM_MESSAGES.denied : TO_CONFIRM_MESSAGES.failed}
      </FormAlert>
    );
  }
  if (state.entries.length === 0) {
    return (
      <p
        role="status"
        className="rounded-card border border-dashed border-border-strong bg-surface p-5 text-fg"
      >
        {TO_CONFIRM_MESSAGES.empty}
      </p>
    );
  }
  const now = Date.now();
  return (
    <ul aria-label="Requests to confirm, soonest due first" className="flex flex-col gap-3">
      {state.entries.map(({ id, request }) => (
        <li key={id}>
          <RequestCard
            companyId={companyId}
            id={id}
            request={request}
            nowMs={now}
            timeZone={timeZone}
          />
        </li>
      ))}
    </ul>
  );
}

function RequestCard({
  companyId,
  id,
  request,
  nowMs,
  timeZone,
}: {
  companyId: CompanyId;
  id: string;
  request: ConfirmRequestDoc;
  nowMs: number;
  timeZone: string | null;
}) {
  const due = memberDueLine(request, nowMs, timeZone);
  const message = request.message.trim();
  return (
    <article className="flex flex-col gap-2 rounded-card border border-border bg-surface p-4">
      <p className="text-sm">
        <span
          className={
            due.overdue
              ? 'rounded-full bg-warning-bg px-2.5 py-0.5 font-semibold text-warning-fg'
              : 'text-fg-muted'
          }
        >
          {due.text}
        </span>
      </p>
      {message === '' ? null : <p className="break-words text-fg">{message}</p>}
      <p className="text-sm text-fg-muted">
        From {askedBy(request)} · {itemsToConfirmText(request.remaining)}
      </p>
      <Link
        href={companyHref(companyId, 'toConfirm', { request: id })}
        className="inline-flex min-h-11 items-center gap-1 self-start font-semibold text-link underline underline-offset-2"
      >
        {request.remaining === 1 ? 'See the item' : `See the ${String(request.remaining)} items`}
        <span className="sr-only">, from {askedBy(request)}</span>
        <Icon icon={ChevronRight} className="size-4" />
      </Link>
    </article>
  );
}

/** One request's items, 25 at a time by name, each a link to the item. */
function RequestItems({ companyId, requestId }: { companyId: CompanyId; requestId: string }) {
  const [request, setRequest] = useState<ConfirmRequestDoc | null | 'loading'>('loading');
  const [items, setItems] = useState<RequestItemEntry[]>([]);
  const [cursor, setCursor] = useState<QueryDocumentSnapshot | null>(null);
  const [failed, setFailed] = useState(false);

  const more = useCallback(
    async (after: QueryDocumentSnapshot | null) => {
      try {
        const page = await requestsApi.items(companyId, requestId, after);
        setItems((list) => [...list, ...page.entries]);
        setCursor(page.cursor);
      } catch {
        setFailed(true);
      }
    },
    [companyId, requestId],
  );

  useEffect(() => {
    let current = true;
    requestsApi
      .request(companyId, requestId)
      // Not meant for them (refused), missing or closed: nothing of it is shown.
      .then((found) => {
        if (!current) return;
        const open = found !== null && found.status === 'open' ? found : null;
        setRequest(open);
        if (open !== null) void more(null);
      })
      .catch(() => {
        if (current) setRequest(null);
      });
    return () => {
      current = false;
    };
  }, [companyId, requestId, more]);

  if (request === 'loading') {
    return (
      <p role="status" className="text-fg-muted">
        Loading the request…
      </p>
    );
  }
  if (request === null) return <FormAlert tone="info">{TO_CONFIRM_MESSAGES.missing}</FormAlert>;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-fg-muted">
        From {askedBy(request)} · {itemsToConfirmText(request.remaining)}
      </p>
      {request.message.trim() === '' ? null : (
        <p className="break-words text-fg">{request.message}</p>
      )}
      {failed ? <FormAlert tone="error">{TO_CONFIRM_MESSAGES.itemsFailed}</FormAlert> : null}
      <ul
        aria-label="Items in this request"
        className="flex flex-col divide-y divide-border rounded-card border border-border bg-surface"
      >
        {items.map(({ id, item }) => (
          <li key={id}>
            <Link
              href={companyHref(companyId, 'item', { item: id })}
              className="flex min-h-12 items-center gap-3 px-4 py-3 hover:bg-surface-sunken"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-semibold break-words text-fg">{item.itemName}</span>
                <span className="text-sm text-fg-muted">{itemLine(item, false, null)}</span>
              </span>
              <Icon icon={ChevronRight} className="size-5 shrink-0 text-fg-muted" />
            </Link>
          </li>
        ))}
      </ul>
      {cursor !== null ? (
        <Button
          variant="secondary"
          className="sm:w-auto sm:self-start"
          onClick={() => void more(cursor)}
        >
          Load more items
        </Button>
      ) : null}
    </div>
  );
}
