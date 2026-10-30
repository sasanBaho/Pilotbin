'use client';

import type { CompanyId } from '@pilotbin/shared';
import {
  ChevronRight,
  CircleCheck,
  ClipboardCheck,
  Clock,
  PackageX,
  TrendingDown,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';

import { Icon } from '../../../components/ui/icons';
import { formatShortDate } from '../../../lib/format/dates';
import { companyHref } from '../../../lib/routes/company-href';
import { DEFAULT_PARAMS, listParamsQuery } from '../../items/list-params';
import type { OpenRequests } from '../queries/dashboard-queries';
import type { CardState, useCardValue } from '../queries/use-card-value';
import { CARD_MESSAGES, RetryButton, SectionTitle, useAnnounceChange } from './dashboard-card';

/** "Next due Thu 29 Oct", or "Overdue · was due Tue 27 Oct": in words, not colour alone. */
export function soonestDueText(dueMs: number, nowMs: number, timeZone: string | null): string {
  const due = formatShortDate(dueMs, timeZone);
  return dueMs < nowMs ? `Overdue · was due ${due}` : `Next due ${due}`;
}

export const TODO_HEADING = 'To do';
export const TODO_MESSAGES = {
  empty: 'Nothing needs you right now.',
} as const;

const count = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`;

type Tone = 'out' | 'low' | 'neutral';
const TONES: Record<Tone, string> = {
  out: 'bg-attention-tint text-attention-tint-fg',
  low: 'bg-low-bg text-low-fg',
  neutral: 'bg-tint text-tint-fg',
};

/** A row's call to action: the first row's is tangerine, the others graphite or a chevron. */
type Action = { label: string; style: 'attention' | 'primary' } | null;

interface Task {
  key: string;
  /** What this row is about, for loading and failure ("Items to confirm"). */
  title: string;
  state: CardState<unknown>;
  retry: () => void;
  /**
   * The stock counts fail and retry on the overview card, so here a failed count is left out
   * rather than shown twice.
   */
  failsElsewhere?: true;
  /** Null when there is nothing to do (the row is left out). */
  row: { text: string; detail: string; urgent?: boolean; href: string } | null;
  icon: LucideIcon;
  tone: Tone;
  action: Action;
}

/**
 * To do (D-126, carrying D-116/D-118's inventory checks): what needs the person now, most urgent
 * first. Out-of-stock items, items to confirm (every member), open requests with the soonest due
 * date (managers), and low-stock items. A row shows only when there is something to do; each
 * loads and fails on its own, quietly, with Try again. A change in the items to confirm or the
 * open requests is said politely. `onCount` reports how many rows are showing once all are read.
 */
export function TodoList({
  companyId,
  isManager,
  timeZone,
  out,
  low,
  toConfirm,
  open,
  announce,
}: {
  companyId: CompanyId;
  isManager: boolean;
  timeZone: string | null;
  out: ReturnType<typeof useCardValue<number>>;
  low: ReturnType<typeof useCardValue<number>>;
  toConfirm: ReturnType<typeof useCardValue<number>>;
  open: ReturnType<typeof useCardValue<OpenRequests>>;
  announce: (message: string) => void;
}) {
  const confirmN = toConfirm.state.status === 'ready' ? toConfirm.state.value : null;
  useAnnounceChange(
    confirmN === null ? null : count(confirmN, 'Item to confirm', 'Items to confirm'),
    announce,
  );
  const openN = open.state.status === 'ready' ? open.state.value.count : null;
  useAnnounceChange(
    openN === null || !isManager ? null : count(openN, 'Open request', 'Open requests'),
    announce,
  );

  const tasks = todoTasks({ companyId, isManager, timeZone, out, low, toConfirm, open });
  const loaded = tasks.every((t) => t.state.status !== 'loading');
  const rows = tasks.filter((t) => shows(t));

  return (
    <section aria-labelledby="dashboard-todo" className="flex flex-col gap-3">
      <SectionTitle id="dashboard-todo">{TODO_HEADING}</SectionTitle>
      {loaded && rows.length === 0 ? (
        <p className="flex min-h-16 items-center gap-3 rounded-card border border-border bg-surface px-4 text-fg">
          <span
            aria-hidden="true"
            className="grid size-11 flex-none place-items-center rounded-tile bg-success-bg text-success-fg"
          >
            <Icon icon={CircleCheck} className="size-6" strokeWidth={2.2} />
          </span>
          {TODO_MESSAGES.empty}
        </p>
      ) : (
        <ul className="grid grid-cols-1 gap-2 xl:grid-cols-2">
          {rows.map((task) => (
            <li key={task.key} className="min-w-0">
              <TodoRow task={task} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** A row shows while it loads, when it failed here, and when there is something to do. */
const shows = (t: Task) =>
  t.state.status === 'loading' ||
  (t.state.status === 'error' && t.failsElsewhere !== true) ||
  (t.state.status === 'ready' && t.row !== null);

/** How many To do rows show, once every part has loaded (the overview's headline); else null. */
export function todoCount(args: Parameters<typeof todoTasks>[0]): number | null {
  const tasks = todoTasks(args);
  if (tasks.some((t) => t.state.status === 'loading')) return null;
  return tasks.filter((t) => t.state.status === 'ready' && t.row !== null).length;
}

function todoTasks({
  companyId,
  isManager,
  timeZone,
  out,
  low,
  toConfirm,
  open,
}: {
  companyId: CompanyId;
  isManager: boolean;
  timeZone: string | null;
  out: ReturnType<typeof useCardValue<number>>;
  low: ReturnType<typeof useCardValue<number>>;
  toConfirm: ReturnType<typeof useCardValue<number>>;
  open: ReturnType<typeof useCardValue<OpenRequests>>;
}): Task[] {
  const items = (show: 'low' | 'out') =>
    companyHref(companyId, 'items', listParamsQuery({ ...DEFAULT_PARAMS, show }));
  const value = <T,>(s: CardState<T>) => (s.status === 'ready' ? s.value : null);
  const outN = value(out.state);
  const lowN = value(low.state);
  const confirmN = value(toConfirm.state);
  const requests = value(open.state);

  const tasks: Task[] = [
    {
      key: 'out',
      title: 'Out-of-stock items',
      failsElsewhere: true,
      state: out.state,
      retry: out.retry,
      row:
        outN !== null && outN > 0
          ? {
              text: `${count(outN, 'item is', 'items are')} out of stock`,
              detail: 'Reorder or update their stock',
              href: items('out'),
            }
          : null,
      icon: PackageX,
      tone: 'out',
      action: { label: 'Review', style: 'attention' },
    },
    {
      key: 'confirm',
      title: 'Items to confirm',
      state: toConfirm.state,
      retry: toConfirm.retry,
      row:
        confirmN !== null && confirmN > 0
          ? {
              text: count(confirmN, 'item to confirm', 'items to confirm'),
              detail: 'From inventory check requests',
              href: companyHref(companyId, 'toConfirm'),
            }
          : null,
      icon: ClipboardCheck,
      tone: 'low',
      action: { label: 'Start', style: 'primary' },
    },
  ];
  if (isManager) {
    const overdue =
      requests !== null && requests.soonestDueMs !== null && requests.soonestDueMs < Date.now();
    tasks.push({
      key: 'requests',
      title: 'Open requests',
      state: open.state,
      retry: open.retry,
      row:
        requests !== null && requests.count > 0
          ? {
              text: count(requests.count, 'open request', 'open requests'),
              detail:
                requests.soonestDueMs === null
                  ? 'Inventory check requests'
                  : soonestDueText(requests.soonestDueMs, Date.now(), timeZone),
              urgent: overdue,
              href: companyHref(companyId, 'activity', { view: 'requests' }),
            }
          : null,
      icon: Clock,
      tone: overdue ? 'out' : 'neutral',
      action: null,
    });
  }
  tasks.push({
    key: 'low',
    title: 'Low-stock items',
    failsElsewhere: true,
    state: low.state,
    retry: low.retry,
    row:
      lowN !== null && lowN > 0
        ? {
            text: `${count(lowN, 'item is', 'items are')} running low`,
            detail: 'Below their minimum',
            href: items('low'),
          }
        : null,
    icon: TrendingDown,
    tone: 'low',
    action: null,
  });
  return tasks;
}

const ROW =
  'flex min-h-18 items-center gap-3 rounded-card border border-border bg-surface p-3 shadow-sm';

function TodoRow({ task }: { task: Task }) {
  const glyph = (
    <span
      aria-hidden="true"
      className={`grid size-11 flex-none place-items-center rounded-tile ${TONES[task.tone]}`}
    >
      <Icon icon={task.icon} className="size-6" strokeWidth={2.2} />
    </span>
  );
  if (task.state.status === 'error') {
    return (
      <div className={ROW}>
        {glyph}
        <p className="min-w-0 flex-1 text-sm text-fg-muted">
          <span className="font-bold text-fg">{task.title}</span>
          <br />
          {CARD_MESSAGES.failed}
        </p>
        <RetryButton label={task.title} onRetry={task.retry} />
      </div>
    );
  }
  if (task.state.status === 'loading' || task.row === null) {
    return (
      <div className={ROW}>
        {glyph}
        <p className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="sr-only">Loading {task.title}</span>
          <span
            aria-hidden="true"
            className="block h-4 w-40 max-w-full animate-pulse rounded-full bg-surface-sunken motion-reduce:animate-none"
          />
          <span
            aria-hidden="true"
            className="block h-3 w-24 animate-pulse rounded-full bg-surface-sunken motion-reduce:animate-none"
          />
        </p>
      </div>
    );
  }
  const { row, action } = task;
  return (
    <Link href={row.href} className={`${ROW} hover:border-border-strong hover:shadow-md`}>
      {glyph}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-bold text-fg">{row.text}</span>
        <span
          className={`truncate text-sm ${row.urgent === true ? 'font-bold text-attention-tint-fg' : 'text-fg-muted'}`}
        >
          <span className="sr-only">, </span>
          {row.detail}
        </span>
      </span>
      {action === null ? (
        <Icon icon={ChevronRight} className="size-5 flex-none text-fg-muted" strokeWidth={2.4} />
      ) : (
        <span
          aria-hidden="true"
          className={`inline-flex min-h-9 flex-none items-center rounded-full px-4 text-sm font-extrabold ${
            action.style === 'attention'
              ? 'bg-attention text-on-attention'
              : 'bg-primary text-on-primary'
          }`}
        >
          {action.label}
        </span>
      )}
    </Link>
  );
}
