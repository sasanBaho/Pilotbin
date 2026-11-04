'use client';

import type { CompanyId } from '@pilotbin/shared';
import type { QueryDocumentSnapshot } from 'firebase/firestore';
import { Info, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { formatTime } from '../../../lib/format/dates';
import { groupByDay } from '../../../lib/format/day-groups';
import { Icon } from '../../../components/ui/icons';
import { initials } from '../../dashboard/components/recent-activity';
import { activityTag, TAG_CLASS } from '../activity-tag';
import { companyHref } from '../../../lib/routes/company-href';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyEntitlement, writesAllowed } from '../../company/entitlement-context';
import { ConfirmBanner } from '../../confirm/components/confirm-banner';
import { RequestsView } from '../../confirm/components/requests-view';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { loadActivityPage, loadInviteEmails } from '../api/activity-client';
import type { ActivityEntry } from '../api/audit-page';
import { describeEntry, inviteIdsToLookUp } from '../describe-entry';

export const ACTIVITY_MESSAGES = {
  managersOnly: 'Only managers can see the activity log.',
  denied: 'You no longer have permission to see this.',
  failed: "We couldn't load the activity. Check your connection and try again.",
  empty: 'No activity yet.',
  end: "That's everything.",
  intro: 'What your team did, newest first',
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
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-5">
      {/* D-111: the requests this manager was asked to answer, as on Items. */}
      {role === 'manager' ? <ConfirmBanner companyId={companyId} /> : null}
      {role === 'manager' ? (
        view === 'log' ? (
          <Activity companyId={companyId} tabs={tabs} />
        ) : (
          <>
            <ActivityHeader tabs={tabs} />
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
          <ActivityHeader />
          <FormAlert tone="info">{ACTIVITY_MESSAGES.managersOnly}</FormAlert>
        </>
      )}
    </main>
  );
}

/** The page's title and line, with the views and Refresh beside them (D-155). */
function ActivityHeader({ tabs, refresh }: { tabs?: ReactNode; refresh?: ReactNode }) {
  // One Refresh: beside the title on a phone with the views under them; from 640 px the views
  // and Refresh share the title's row.
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-3 gap-y-4 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:gap-x-2.5">
      <div className="col-start-1 row-start-1 flex min-w-0 flex-col gap-1">
        <h1 className="text-3xl leading-tight font-extrabold tracking-tight text-fg sm:text-4xl">
          Activity
        </h1>
        <p className="text-fg-muted">{ACTIVITY_MESSAGES.intro}</p>
      </div>
      {refresh !== undefined ? (
        <div className="col-start-2 row-start-1 sm:col-start-3">{refresh}</div>
      ) : null}
      {tabs !== undefined ? (
        <div className="col-span-2 row-start-2 sm:col-span-1 sm:col-start-2 sm:row-start-1">
          {tabs}
        </div>
      ) : null}
    </div>
  );
}

/** The two views, as links (each has its own address); the current one is marked. */
function ActivityTabs({ companyId, view }: { companyId: CompanyId; view: 'log' | 'requests' }) {
  const link = (to: 'log' | 'requests', label: string) => (
    <Link
      href={companyHref(companyId, 'activity', to === 'requests' ? { view: 'requests' } : {})}
      aria-current={view === to ? 'page' : undefined}
      className={`inline-flex min-h-11 items-center justify-center rounded-full px-5 text-sm ${
        view === to
          ? 'bg-primary font-extrabold text-on-primary'
          : 'font-bold text-fg hover:bg-surface'
      }`}
    >
      {label}
    </Link>
  );
  return (
    <nav
      aria-label="Activity views"
      className="grid w-full grid-cols-2 gap-1 rounded-full bg-border p-1 sm:inline-flex sm:w-auto"
    >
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
  const listRef = useRef<HTMLElement>(null);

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
      <ActivityHeader
        tabs={tabs}
        refresh={
          <button
            type="button"
            aria-busy={status === 'loading'}
            onClick={() => void loadFirst()}
            className="inline-flex min-h-12 min-w-12 items-center justify-center gap-2 rounded-full border border-control-border bg-surface font-bold text-fg hover:bg-surface-sunken sm:px-5"
          >
            <Icon
              icon={RefreshCw}
              className={`size-[18px] flex-none ${status === 'loading' ? 'motion-safe:animate-spin' : ''}`}
              strokeWidth={2.2}
            />
            <span className="sr-only sm:not-sr-only">
              {status === 'loading' ? 'Refreshing…' : 'Refresh'}
            </span>
          </button>
        }
      />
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
          <section
            ref={listRef}
            aria-label="Activity, newest first"
            className="flex flex-col gap-5"
          >
            {groupByDay(entries, (e) => e.entry.createdAt.toMillis(), timeZone, Date.now()).map(
              (day) => (
                <section
                  key={day.key}
                  aria-labelledby={`day-${day.key}`}
                  className="flex flex-col gap-2.5"
                >
                  <h2
                    id={`day-${day.key}`}
                    className="px-1 text-xs font-extrabold tracking-[0.12em] text-fg-muted uppercase sm:text-[0.8125rem]"
                  >
                    {day.label}
                  </h2>
                  <ol className="flex flex-col rounded-card border border-border bg-surface">
                    {day.entries.map(({ id, entry }) => (
                      <ActivityRow
                        key={id}
                        id={id}
                        entry={entry}
                        described={describeEntry(entry, {
                          inviteEmail: (inviteId) => emails.get(inviteId),
                          timeZone,
                        })}
                        timeZone={timeZone}
                      />
                    ))}
                  </ol>
                </section>
              ),
            )}
          </section>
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
              className="sm:w-auto sm:self-center"
              busy={loadingMore}
              onClick={() => void loadOlder()}
            >
              {loadingMore ? 'Loading…' : 'Load older entries'}
            </Button>
          ) : (
            <p className="text-center text-sm text-fg-muted">{ACTIVITY_MESSAGES.end}</p>
          )}
        </>
      ) : null}
    </>
  );
}

/** "View import" on an import's entries (D-159 §10): Activity and the import are managers-only. */
function ImportLink({ jobId }: { jobId: string }) {
  const { companyId } = useActiveCompany();
  return (
    <Link
      href={companyHref(companyId, 'importJob', { job: jobId })}
      className="font-semibold whitespace-nowrap text-link underline underline-offset-2"
    >
      View import
    </Link>
  );
}

/**
 * One entry (D-155): the person's initials, the sentence, the time (the day is the heading
 * above), and a tag for the kind of change. Entries by Pilotbin or with no person get a neutral
 * mark instead of initials.
 */
function ActivityRow({
  id,
  entry,
  described,
  timeZone,
}: {
  id: string;
  entry: ActivityEntry['entry'];
  described: ReturnType<typeof describeEntry>;
  timeZone: string | null;
}) {
  const at = entry.createdAt.toMillis();
  const tag = activityTag(entry);
  const person = described.actor !== undefined && entry.actorType === 'user';
  return (
    <li
      data-entry-id={id}
      tabIndex={-1}
      className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-0.5 border-t border-border px-4 py-3 first:border-t-0 sm:grid-cols-[auto_minmax(0,1fr)_auto_3.5rem] sm:items-center sm:gap-x-3.5 sm:px-5 sm:py-3.5"
    >
      <span
        aria-hidden="true"
        className="row-span-2 grid size-9 place-items-center rounded-full bg-tint text-xs font-extrabold text-tint-fg sm:row-span-1 sm:size-10 sm:text-sm"
      >
        {person ? initials(described.actor ?? '') : <Icon icon={Info} className="size-4" />}
      </span>
      <p className="col-start-2 row-start-1 break-words text-fg">
        {described.actor === undefined ? null : (
          <strong className="font-extrabold">{described.actor} </strong>
        )}
        {described.text}
        {described.by === undefined ? null : (
          <span className="text-fg-muted"> · by {described.by}</span>
        )}
        {described.importJobId === undefined ? null : (
          <>
            {' '}
            <ImportLink jobId={described.importJobId} />
          </>
        )}
      </p>
      {/* It repeats the sentence, so it is hidden from assistive tech. */}
      <span
        aria-hidden="true"
        className={`col-start-3 row-start-1 mt-0.5 rounded-full px-2.5 py-0.5 text-xs font-extrabold whitespace-nowrap sm:mt-0 ${TAG_CLASS[tag.tone]}`}
      >
        {tag.text}
      </span>
      <time
        dateTime={new Date(at).toISOString()}
        className="col-start-2 row-start-2 text-sm text-fg-muted tabular-nums sm:col-start-4 sm:row-start-1 sm:text-right"
      >
        {formatTime(at, timeZone)}
      </time>
    </li>
  );
}
