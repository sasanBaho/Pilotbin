'use client';

import type { CompanyId } from '@pilotbin/shared';
import type { QueryDocumentSnapshot } from 'firebase/firestore';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { formatDateTime } from '../../../lib/format/dates';
import { companyHref } from '../../../lib/routes/company-href';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyEntitlement, writesAllowed } from '../../company/entitlement-context';
import { ConfirmBanner } from '../../confirm/components/confirm-banner';
import { RequestsView } from '../../confirm/components/requests-view';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { loadActivityPage, loadInviteEmails } from '../api/activity-client';
import type { ActivityEntry } from '../api/audit-page';
import { describeEntry, inviteIdsToLookUp } from '../describe-entry';
import { PageHeader } from '../../../components/ui/page-header';

export const ACTIVITY_MESSAGES = {
  managersOnly: 'Only managers can see the activity log.',
  denied: 'You no longer have permission to see this.',
  failed: "We couldn't load the activity. Check your connection and try again.",
  empty: 'No activity yet.',
  end: "That's everything.",
} as const;

/**
 * /c/activity/ (D-069 task 6): the company's audit log for its managers, newest first, 25 at a
 * time with "Load older entries" and a Refresh button; one-time reads, no filters. An employee
 * gets a notice and nothing is read. Security Rules are the real gate: only active managers of
 * the company can read its audit log.
 *
 * Two views (D-109): the log, and Requests (`?view=requests`, one request at `&request=`), as
 * links so a request can be linked to.
 */
export function ActivityView() {
  const { companyId, role } = useActiveCompany();
  const params = useSearchParams();
  const view = params.get('view') === 'requests' ? 'requests' : 'log';
  const { entitlement, refresh } = useCompanyEntitlement();
  const { timeZone } = useCompanyHeader(companyId);
  const tabs = <ActivityTabs companyId={companyId} view={view} />;
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      {/* D-111: the requests this manager was asked to answer, as on Items. */}
      {role === 'manager' ? <ConfirmBanner companyId={companyId} /> : null}
      {role === 'manager' ? (
        view === 'log' ? (
          <Activity companyId={companyId} tabs={tabs} />
        ) : (
          <>
            <PageHeader section="activity" title="Activity" />
            {tabs}
            <RequestsView
              companyId={companyId}
              requestId={params.get('request')}
              timeZone={timeZone}
              canWrite={writesAllowed(entitlement)}
              onEntitlementChange={refresh}
            />
          </>
        )
      ) : (
        <>
          <PageHeader section="activity" title="Activity" />
          <FormAlert tone="info">{ACTIVITY_MESSAGES.managersOnly}</FormAlert>
        </>
      )}
    </main>
  );
}

/** The two views, as links (each has its own address); the current one is marked. */
function ActivityTabs({ companyId, view }: { companyId: CompanyId; view: 'log' | 'requests' }) {
  const link = (to: 'log' | 'requests', label: string) => (
    <Link
      href={companyHref(companyId, 'activity', to === 'requests' ? { view: 'requests' } : {})}
      aria-current={view === to ? 'page' : undefined}
      className={`inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-semibold ${
        view === to
          ? 'border-primary bg-primary text-on-primary'
          : 'border-border-strong bg-surface text-fg hover:bg-surface-sunken'
      }`}
    >
      {label}
    </Link>
  );
  return (
    <nav aria-label="Activity views" className="flex gap-2">
      {link('log', 'Log')}
      {link('requests', 'Requests')}
    </nav>
  );
}

type Status = 'loading' | 'ready' | 'denied' | 'failed';

const isDenied = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === 'permission-denied';

function Activity({ companyId, tabs }: { companyId: CompanyId; tabs: ReactNode }) {
  const { timeZone } = useCompanyHeader(companyId);
  const [status, setStatus] = useState<Status>('loading');
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const [emails, setEmails] = useState<ReadonlyMap<string, string>>(new Map());
  const [malformed, setMalformed] = useState(0);
  const [cursor, setCursor] = useState<QueryDocumentSnapshot | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  /** Bumped by Refresh, so a slower answer from before it is ignored. */
  const generation = useRef(0);
  const focusId = useRef<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);

  /** Looks up the invite emails a page needs and adds them to what is known. */
  const withEmails = useCallback(
    async (page: ActivityEntry[]) => {
      const ids = inviteIdsToLookUp(page.map((e) => e.entry));
      if (ids.length === 0) return new Map<string, string>();
      return loadInviteEmails(companyId, ids);
    },
    [companyId],
  );

  const loadFirst = useCallback(async () => {
    generation.current += 1;
    const mine = generation.current;
    setStatus('loading');
    setMoreFailed(null);
    try {
      const page = await loadActivityPage(companyId, null);
      const found = await withEmails(page.entries);
      if (mine !== generation.current) return;
      setEntries(page.entries);
      setEmails(found);
      setMalformed(page.malformed);
      setCursor(page.cursor);
      setStatus('ready');
      setAnnouncement(
        page.entries.length === 0
          ? ACTIVITY_MESSAGES.empty
          : `Showing the latest ${String(page.entries.length)} entries.`,
      );
    } catch (error) {
      if (mine !== generation.current) return;
      setStatus(isDenied(error) ? 'denied' : 'failed');
    }
  }, [companyId, withEmails]);

  useEffect(() => {
    void loadFirst();
  }, [loadFirst]);

  async function loadOlder() {
    if (cursor === null || loadingMore) return;
    const mine = generation.current;
    setLoadingMore(true);
    setMoreFailed(null);
    try {
      const page = await loadActivityPage(companyId, cursor);
      const found = await withEmails(page.entries);
      if (mine !== generation.current) return;
      setEntries((current) => [...current, ...page.entries]);
      setEmails((current) => new Map([...current, ...found]));
      setMalformed((n) => n + page.malformed);
      setCursor(page.cursor);
      focusId.current = page.entries[0]?.id ?? null;
      setAnnouncement(
        page.entries.length === 0
          ? ACTIVITY_MESSAGES.end
          : `Loaded ${String(page.entries.length)} older entries.`,
      );
    } catch (error) {
      if (mine !== generation.current) return;
      setMoreFailed(isDenied(error) ? ACTIVITY_MESSAGES.denied : ACTIVITY_MESSAGES.failed);
    } finally {
      if (mine === generation.current) setLoadingMore(false);
    }
  }

  // After "Load older entries", focus the first entry that arrived.
  useEffect(() => {
    if (focusId.current === null) return;
    const id = focusId.current;
    [...(listRef.current?.querySelectorAll<HTMLElement>('[data-entry-id]') ?? [])]
      .find((item) => item.dataset['entryId'] === id)
      ?.focus();
    focusId.current = null;
  }, [entries]);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PageHeader section="activity" title="Activity" />
        <Button
          variant="secondary"
          className="sm:w-auto"
          busy={status === 'loading'}
          onClick={() => void loadFirst()}
        >
          {status === 'loading' ? 'Refreshing…' : 'Refresh'}
        </Button>
      </div>
      {tabs}
      <p role="status" className="sr-only">
        {announcement}
      </p>

      {status === 'loading' && entries.length === 0 ? (
        <p className="text-fg-muted">Loading activity…</p>
      ) : null}
      {status === 'denied' ? <FormAlert tone="error">{ACTIVITY_MESSAGES.denied}</FormAlert> : null}
      {status === 'failed' ? <FormAlert tone="error">{ACTIVITY_MESSAGES.failed}</FormAlert> : null}
      {status === 'ready' && entries.length === 0 ? (
        <p className="text-fg-muted">{ACTIVITY_MESSAGES.empty}</p>
      ) : null}

      {(status === 'ready' || status === 'loading') && entries.length > 0 ? (
        <>
          <ol ref={listRef} aria-label="Activity, newest first" className="flex flex-col gap-2">
            {entries.map(({ id, entry }) => {
              const described = describeEntry(entry, {
                inviteEmail: (inviteId) => emails.get(inviteId),
                timeZone,
              });
              const at = entry.createdAt.toMillis();
              return (
                <li
                  key={id}
                  data-entry-id={id}
                  tabIndex={-1}
                  className="flex flex-col gap-1 rounded-control border border-border bg-surface p-4"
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
                  <time dateTime={new Date(at).toISOString()} className="text-sm text-fg-muted">
                    {formatDateTime(at, timeZone)}
                  </time>
                </li>
              );
            })}
          </ol>
          {malformed > 0 ? (
            <p className="text-sm text-fg-muted">
              {malformed === 1
                ? "1 entry couldn't be shown."
                : `${String(malformed)} entries couldn't be shown.`}
            </p>
          ) : null}
          {moreFailed !== null ? <FormAlert tone="error">{moreFailed}</FormAlert> : null}
          {cursor !== null ? (
            <Button
              variant="secondary"
              className="sm:w-auto sm:self-start"
              busy={loadingMore}
              onClick={() => void loadOlder()}
            >
              {loadingMore ? 'Loading…' : 'Load older entries'}
            </Button>
          ) : (
            <p className="text-sm text-fg-muted">{ACTIVITY_MESSAGES.end}</p>
          )}
        </>
      ) : null}
    </>
  );
}
