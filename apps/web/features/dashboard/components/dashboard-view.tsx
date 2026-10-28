'use client';

import type { CompanyId, ItemCountKind } from '@pilotbin/shared';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Icon } from '../../../components/ui/icons';
import { PageHeader } from '../../../components/ui/page-header';
import { formatShortDate } from '../../../lib/format/dates';
import { companyHref } from '../../../lib/routes/company-href';
import { useAuth } from '../../auth/auth-provider';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyEntitlement, writesAllowed } from '../../company/entitlement-context';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { DEFAULT_PARAMS, listParamsQuery, type ItemShow } from '../../items/list-params';
import { dashboardApi, type OpenRequests } from '../queries/dashboard-queries';
import { useCardValue } from '../queries/use-card-value';
import { DashboardCard, type CardTone } from './dashboard-card';

export const DASHBOARD_MESSAGES = {
  noItems: 'No items yet.',
} as const;

/** Changes that arrive this close together (one re-read) are said together, once. */
export const ANNOUNCE_GATHER_MS = 400;

/** "1 active item", "12 active items". */
const plural = (n: number, one: string, many: string) => ({
  number: String(n),
  words: n === 1 ? one : many,
});

/** Each count card: its words, and the Items list it opens (the list its count filters). */
export const ITEM_CARDS: Record<
  ItemCountKind,
  { one: string; many: string; show: ItemShow; tone: CardTone }
> = {
  active: { one: 'Active item', many: 'Active items', show: 'all', tone: 'plain' },
  low: { one: 'Low-stock item', many: 'Low-stock items', show: 'low', tone: 'low' },
  out: { one: 'Out-of-stock item', many: 'Out-of-stock items', show: 'out', tone: 'out' },
};

/** "Next due Thu 29 Oct", or "Overdue · was due Tue 27 Oct": in words, not colour alone. */
export function soonestDueText(dueMs: number, nowMs: number, timeZone: string | null): string {
  const due = formatShortDate(dueMs, timeZone);
  return dueMs < nowMs ? `Overdue · was due ${due}` : `Next due ${due}`;
}

/**
 * /c/dashboard/ (FR-DASH-01, D-116), every member. Stock: active, low-stock and out-of-stock
 * items, each a `count()` and a link to that Items list. Inventory checks: items to confirm (the
 * banner's two sums, every member) and, for managers, the open requests with the soonest due
 * date. Each card loads, fails and retries on its own; all read again when the page comes back
 * into view. Pending reports and Ordered/overdue items wait for Phase 6 (D-116).
 */
export function DashboardView() {
  const { companyId, role } = useActiveCompany();
  const isManager = role === 'manager';
  const auth = useAuth();
  const uid = auth.status === 'signed_in' ? auth.user.uid : null;
  const { timeZone } = useCompanyHeader(companyId);
  const { entitlement } = useCompanyEntitlement();
  const [announcement, setAnnouncement] = useState('');
  const gathered = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const announce = useCallback((message: string) => {
    gathered.current.push(message);
    if (timer.current !== null) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      setAnnouncement(`${gathered.current.join('. ')}.`);
      gathered.current = [];
    }, ANNOUNCE_GATHER_MS);
  }, []);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const active = useItemCount(companyId, 'active');
  const low = useItemCount(companyId, 'low');
  const out = useItemCount(companyId, 'out');
  const toConfirm = useCardValue(
    useCallback(() => dashboardApi.itemsToConfirm(companyId, uid ?? ''), [companyId, uid]),
    uid !== null,
  );
  const open = useCardValue(
    useCallback(() => dashboardApi.openRequests(companyId), [companyId]),
    isManager,
  );
  const counts = { active, low, out };
  const empty =
    active.state.status === 'ready' && active.state.value === 0 && writesAllowed(entitlement);

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <PageHeader section="home" title="Dashboard" />
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>

      <section aria-labelledby="dashboard-stock" className="flex flex-col gap-3">
        <h2 id="dashboard-stock" className="text-lg font-bold text-fg">
          Stock
        </h2>
        <ul className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          {(Object.keys(ITEM_CARDS) as ItemCountKind[]).map((kind) => {
            const card = ITEM_CARDS[kind];
            const { state, retry } = counts[kind];
            return (
              <li key={kind} className={kind === 'active' ? 'col-span-2 lg:col-span-1' : ''}>
                <DashboardCard
                  href={companyHref(
                    companyId,
                    'items',
                    listParamsQuery({ ...DEFAULT_PARAMS, show: card.show }),
                  )}
                  title={card.many}
                  state={state}
                  text={(n) => plural(n, card.one, card.many)}
                  tone={(n) => (n > 0 ? card.tone : 'plain')}
                  onRetry={retry}
                  announce={announce}
                />
              </li>
            );
          })}
        </ul>
        {empty ? (
          <div className="flex flex-wrap items-center gap-3 rounded-card border border-dashed border-border-strong bg-surface p-4">
            <p className="text-fg">{DASHBOARD_MESSAGES.noItems}</p>
            <Link
              href={companyHref(companyId, 'newItem')}
              className="inline-flex min-h-11 items-center gap-2 rounded-control bg-attention px-4 font-bold text-on-attention hover:bg-attention-hover"
            >
              <Icon icon={Plus} strokeWidth={2.4} />
              Add item
            </Link>
          </div>
        ) : null}
      </section>

      <section aria-labelledby="dashboard-checks" className="flex flex-col gap-3">
        <h2 id="dashboard-checks" className="text-lg font-bold text-fg">
          Inventory checks
        </h2>
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <li>
            <DashboardCard
              href={companyHref(companyId, 'toConfirm')}
              title="Items to confirm"
              state={toConfirm.state}
              text={(n: number) => plural(n, 'Item to confirm', 'Items to confirm')}
              tone={(n) => (n > 0 ? 'attention' : 'plain')}
              onRetry={toConfirm.retry}
              announce={announce}
            />
          </li>
          {isManager ? (
            <li>
              <DashboardCard
                href={companyHref(companyId, 'activity', { view: 'requests' })}
                title="Open requests"
                state={open.state}
                text={(r: OpenRequests) => ({
                  ...plural(r.count, 'Open request', 'Open requests'),
                  ...(r.soonestDueMs === null
                    ? {}
                    : { detail: soonestDueText(r.soonestDueMs, Date.now(), timeZone) }),
                })}
                tone={() => 'plain'}
                onRetry={open.retry}
                announce={announce}
              />
            </li>
          ) : null}
        </ul>
      </section>
    </main>
  );
}

function useItemCount(companyId: CompanyId, kind: ItemCountKind) {
  return useCardValue(
    useCallback(() => dashboardApi.countItems(companyId, kind), [companyId, kind]),
    true,
  );
}
