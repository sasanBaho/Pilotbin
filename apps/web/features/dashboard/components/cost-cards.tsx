'use client';

import { zonedDayKey, type CompanyId, type Currency } from '@pilotbin/shared';
import type { DocumentSnapshot } from 'firebase/firestore';
import Link from 'next/link';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';

import { track } from '../../../lib/analytics/analytics';
import { companyHref } from '../../../lib/routes/company-href';
import { useAuth } from '../../auth/auth-provider';
import {
  customProblem,
  DEFAULT_RANGE,
  RANGE_KINDS,
  resolveRange,
  type DayRange,
  type Granularity,
  type ItemRange,
  type RangeChoice,
  type RangeKind,
} from '../cost-range';
import {
  barName,
  changeText,
  chartLabel,
  compactMoney,
  COST_MESSAGES as M,
  coverageText,
  dayName,
  footnote,
  money,
  monthName,
  partialText,
  RANGE_LABELS,
  rangeText,
  usedText,
} from '../cost-text';
import { loadCosts, type CostView } from '../queries/cost-load';
import { costApi, type CostRow } from '../queries/cost-queries';
import { useCardValue } from '../queries/use-card-value';
import { CARD_MESSAGES, RetryButton } from './dashboard-card';

/** Bars start this far apart (ms), so they grow one after another; capped for long ranges. */
export const STAGGER_MS = 30;
const STAGGER_TOTAL_MS = 600;
/** The chart's bar area, in px: the tallest bar fills it. */
const BAR_AREA_PX = 160;
const TOP_SIZE = 10;
const MORE_SIZE = 20;
/** On a phone, Top items shows this many until "Show all 10". */
const PHONE_ROWS = 5;

const CARD = 'flex min-w-0 flex-col gap-4 rounded-card border border-border bg-surface p-4 sm:p-5';

/** Where this person's last choice is kept, on this device (a convenience, never shared). */
export const rangeStorageKey = (uid: string | null, companyId: string) =>
  `pilotbin.costRange.${uid ?? 'anon'}.${companyId}`;

function readChoice(key: string, today: string): RangeChoice {
  try {
    const raw = globalThis.localStorage.getItem(key);
    if (raw === null) return { kind: DEFAULT_RANGE };
    const parsed = JSON.parse(raw) as { kind?: unknown; from?: unknown; to?: unknown };
    const kind = RANGE_KINDS.find((k) => k === parsed.kind);
    if (kind === undefined) return { kind: DEFAULT_RANGE };
    if (kind !== 'custom') return { kind };
    const custom = { from: String(parsed.from), to: String(parsed.to) };
    return customProblem(custom, today) === null ? { kind, custom } : { kind: DEFAULT_RANGE };
  } catch {
    return { kind: DEFAULT_RANGE };
  }
}

function saveChoice(key: string, choice: RangeChoice) {
  try {
    globalThis.localStorage.setItem(
      key,
      JSON.stringify({ kind: choice.kind, ...(choice.custom ?? {}) }),
    );
  } catch {
    // Private windows and blocked storage: the choice just isn't remembered.
  }
}

/**
 * Material costs and Top items by cost (D-195), managers only: the page renders neither for an
 * employee, and the rules refuse them `usageMonths` anyway. One period drives both: Last 30 days,
 * This month (the default), This year, Last year or Custom, remembered on this device.
 */
export function CostCards({
  companyId,
  currency,
  timeZone,
  nowMs,
}: {
  companyId: CompanyId;
  currency: Currency;
  timeZone: string;
  nowMs: number;
}) {
  const auth = useAuth();
  const uid = auth.status === 'signed_in' ? auth.user.uid : null;
  const today = zonedDayKey(nowMs, timeZone);
  const key = rangeStorageKey(uid, companyId);
  const [choice, setChoice] = useState<RangeChoice>(() => readChoice(key, today));
  const choose = (next: RangeChoice) => {
    setChoice(next);
    saveChoice(key, next);
  };
  const range = resolveRange(choice, today);
  // Seen by a manager (D-209): once per visit to the page.
  useEffect(() => {
    track('analytics_viewed', {});
  }, []);
  const view = useCardValue(
    useCallback(
      () => loadCosts(companyId, { from: range.from, to: range.to }),
      [companyId, range.from, range.to],
    ),
    true,
  );
  const ready = view.state.status === 'ready' ? view.state.value : null;
  return (
    <>
      <MaterialCosts
        companyId={companyId}
        currency={currency}
        today={today}
        choice={choice}
        onChoose={choose}
        view={view}
      />
      <TopItems
        key={`${range.from}_${range.to}`}
        companyId={companyId}
        currency={currency}
        view={ready}
        failed={view.state.status === 'error'}
        onRetry={view.retry}
      />
    </>
  );
}

function Failed({ label, onRetry }: { label: string; onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p className="text-fg-muted">{CARD_MESSAGES.failed}</p>
      <RetryButton label={label} onRetry={onRetry} />
    </div>
  );
}

function PeriodPicker({
  today,
  choice,
  onChoose,
}: {
  today: string;
  choice: RangeChoice;
  onChoose: (choice: RangeChoice) => void;
}) {
  const pickerId = useId();
  const fromId = useId();
  const toId = useId();
  const [editing, setEditing] = useState(false);
  const shown = resolveRange(choice, today);
  const [draft, setDraft] = useState<DayRange>(shown);
  const [problem, setProblem] = useState<string | null>(null);
  const custom = editing || choice.kind === 'custom';
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={pickerId} className="sr-only">
        {M.range}
      </label>
      <select
        id={pickerId}
        value={editing ? 'custom' : choice.kind}
        onChange={(event) => {
          const kind = event.target.value as RangeKind;
          setProblem(null);
          if (kind === 'custom') {
            setDraft(shown);
            setEditing(true);
          } else {
            setEditing(false);
            onChoose({ kind });
          }
        }}
        className="min-h-11 rounded-control border border-control-border bg-surface px-3 font-semibold text-fg"
      >
        {RANGE_KINDS.map((k) => (
          <option key={k} value={k}>
            {RANGE_LABELS[k]}
          </option>
        ))}
      </select>
      {custom ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const why = customProblem(draft, today);
            setProblem(why);
            if (why === null) {
              setEditing(false);
              onChoose({ kind: 'custom', custom: draft });
            }
          }}
        >
          <div className="flex flex-col gap-1">
            <label htmlFor={fromId} className="text-sm font-semibold text-fg">
              {M.from}
            </label>
            <input
              id={fromId}
              type="date"
              value={draft.from}
              max={today}
              onChange={(event) => {
                setDraft({ ...draft, from: event.target.value });
              }}
              className="min-h-11 rounded-control border border-control-border bg-surface px-3 text-fg"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={toId} className="text-sm font-semibold text-fg">
              {M.to}
            </label>
            <input
              id={toId}
              type="date"
              value={draft.to}
              max={today}
              onChange={(event) => {
                setDraft({ ...draft, to: event.target.value });
              }}
              className="min-h-11 rounded-control border border-control-border bg-surface px-3 text-fg"
            />
          </div>
          <button
            type="submit"
            className="min-h-11 rounded-full bg-primary px-4 font-bold text-on-primary hover:bg-primary-hover"
          >
            {M.apply}
          </button>
          {problem === null ? null : (
            <p role="alert" className="w-full text-sm font-semibold text-danger-fg">
              {problem}
            </p>
          )}
        </form>
      ) : null}
    </div>
  );
}

function MaterialCosts({
  companyId,
  currency,
  today,
  choice,
  onChoose,
  view,
}: {
  companyId: CompanyId;
  currency: Currency;
  today: string;
  choice: RangeChoice;
  onChoose: (choice: RangeChoice) => void;
  view: ReturnType<typeof useCardValue<CostView>>;
}) {
  const [shape, setShape] = useState<'chart' | 'table'>('chart');
  // Back to the chart replays its growth, as a fresh load does.
  const [run, setRun] = useState(0);
  const [listOpen, setListOpen] = useState(false);
  const state = view.state;
  const v = state.status === 'ready' ? state.value : null;
  const allZero = v !== null && v.bars.every((b) => b.totalMinor === 0);
  const partial = v !== null && v.coverage.unpriced > 0 ? v.coverage : null;
  const toggle =
    partial === null ? null : (
      <button
        type="button"
        aria-expanded={listOpen}
        onClick={() => {
          setListOpen((open) => !open);
        }}
        className="inline-flex min-h-11 items-center rounded-full px-2 font-bold text-link underline-offset-2 hover:underline"
      >
        {listOpen ? M.hideCosts : M.addCosts}
      </button>
    );
  const inProgress =
    v === null
      ? null
      : v.granularity === 'day'
        ? v.range.to === today
          ? today
          : null
        : v.range.to.slice(0, 7) === today.slice(0, 7)
          ? today.slice(0, 7)
          : null;

  return (
    <section aria-labelledby="dashboard-costs" className={CARD}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="dashboard-costs" className="text-sm font-semibold text-fg-muted">
            {M.title}
          </h2>
          {v === null ? null : (
            <>
              <p className="text-3xl font-extrabold tracking-tight text-fg tabular-nums">
                {money(v.total, currency)}
                <span className="sr-only"> for {rangeText(v.range)}</span>
              </p>
              <p className="text-sm text-fg-muted">{rangeText(v.range)}</p>
              <p className="w-fit rounded-full bg-tint px-3 py-1 text-sm font-semibold text-tint-fg">
                {changeText(v.total, v.previous.range, v.previous.total, currency)}
              </p>
            </>
          )}
        </div>
        <div className="flex flex-wrap items-start gap-2">
          <PeriodPicker
            today={today}
            choice={choice}
            onChoose={(next) => {
              setListOpen(false);
              onChoose(next);
            }}
          />
          <div
            role="group"
            aria-label="Show as"
            className="inline-flex rounded-full border border-border-strong p-0.5"
          >
            {(['chart', 'table'] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={shape === s}
                onClick={() => {
                  if (s === 'chart' && shape !== 'chart') setRun((n) => n + 1);
                  setShape(s);
                }}
                className={`min-h-10 min-w-11 rounded-full px-3 text-sm font-bold ${
                  shape === s ? 'bg-primary text-on-primary' : 'text-fg hover:bg-surface-sunken'
                }`}
              >
                {s === 'chart' ? M.chart : M.table}
              </button>
            ))}
          </div>
        </div>
      </div>

      {state.status === 'loading' ? (
        <div aria-hidden="true" className="h-56 animate-pulse rounded-control bg-surface-sunken" />
      ) : state.status === 'error' ? (
        <Failed label={M.title} onRetry={view.retry} />
      ) : allZero ? (
        <div className="flex flex-wrap items-center gap-2 rounded-control bg-surface-sunken p-4">
          <p className="text-fg">{M.empty}</p>
          {toggle ?? (
            <Link
              href={companyHref(companyId, 'items')}
              className="inline-flex min-h-11 items-center rounded-full px-2 font-bold text-link"
            >
              {M.addCosts}
            </Link>
          )}
        </div>
      ) : shape === 'chart' ? (
        <Chart key={run} view={state.value} inProgress={inProgress} currency={currency} />
      ) : (
        <BarTable view={state.value} inProgress={inProgress} currency={currency} />
      )}

      {v === null || allZero ? null : (
        <p className="text-xs text-fg-muted">{footnote(inProgress, v.granularity, currency)}</p>
      )}

      {partial === null || v === null || allZero ? null : (
        <div className="rounded-control bg-low-bg p-3 text-sm text-low-fg">
          <p>
            {partialText(
              partial.unpriced,
              partial.changed,
              v.items === null ? v.latestMonth : null,
            )}{' '}
            {toggle}
          </p>
        </div>
      )}
      {listOpen && v !== null ? <UnpricedList companyId={companyId} view={v} /> : null}
    </section>
  );
}

/** Under a bar: the day of the month (some of them on a long run), or the month. */
function axisLabel(key: string, index: number, count: number, granularity: Granularity): string {
  if (granularity === 'month') {
    const short = monthName(key, 'short');
    return index === 0 || key.endsWith('-01') ? `${short} ’${key.slice(2, 4)}` : short;
  }
  const day = Number(key.slice(8, 10));
  if (count <= 16 || index === 0 || day === 1 || day % 5 === 0) return String(day);
  return '';
}

/** The bars: tangerine, the one still in progress a dashed outline; rounded totals above. */
function Chart({
  view,
  inProgress,
  currency,
}: {
  view: CostView;
  inProgress: string | null;
  currency: Currency;
}) {
  const { bars, granularity } = view;
  const max = Math.max(1, ...bars.map((b) => b.totalMinor));
  const count = bars.length;
  const step = Math.min(STAGGER_MS, STAGGER_TOTAL_MS / Math.max(1, count));
  // Many bars: the totals stand on end; a phone has them on end from 7 bars.
  const upright = count > 12 ? 'upright' : count > 6 ? 'phone' : 'never';
  const columns = { gridTemplateColumns: `repeat(${String(count)}, minmax(0, 1fr))` };
  return (
    <figure className="flex flex-col gap-1">
      <div role="img" aria-label={chartLabel(bars, granularity, currency)} className="relative">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col justify-between"
          style={{ height: BAR_AREA_PX }}
        >
          {[0, 1, 2, 3].map((line) => (
            <div key={line} className="border-t border-border" />
          ))}
        </div>
        <ol className="relative grid items-end gap-px sm:gap-1" style={columns}>
          {bars.map((bar, i) => {
            const value = bar.totalMinor;
            const height = value <= 0 ? 0 : Math.max(2, Math.round((BAR_AREA_PX * value) / max));
            const live = bar.key === inProgress;
            const exact = money(value, currency);
            return (
              <li key={bar.key} className="flex min-w-0 flex-col items-center justify-end gap-1">
                {value === 0 ? null : (
                  <span
                    title={`${barName(bar.key, granularity)}: ${exact}`}
                    className={`chart-fade-in text-[10px] leading-none whitespace-nowrap text-fg-muted tabular-nums sm:text-[11px] ${
                      upright === 'upright'
                        ? '[writing-mode:vertical-rl] rotate-180'
                        : upright === 'phone'
                          ? '[writing-mode:vertical-rl] rotate-180 sm:[writing-mode:horizontal-tb] sm:rotate-0'
                          : ''
                    }`}
                    style={{ animationDelay: `${String(Math.round(i * step + 350))}ms` }}
                  >
                    {compactMoney(value, currency)}
                  </span>
                )}
                <div
                  data-bar={bar.key}
                  className={`chart-grow-y w-full max-w-10 rounded-t-[3px] ${
                    live ? 'border-2 border-b-0 border-dashed border-attention' : 'bg-attention'
                  }`}
                  style={{ height, animationDelay: `${String(Math.round(i * step))}ms` }}
                />
              </li>
            );
          })}
        </ol>
      </div>
      <ol
        aria-hidden="true"
        className="grid gap-px border-t border-border-strong pt-1 sm:gap-1"
        style={columns}
      >
        {bars.map((bar, i) => (
          <li
            key={bar.key}
            className="text-center text-[10px] whitespace-nowrap text-fg-muted sm:text-[11px]"
          >
            {axisLabel(bar.key, i, count, granularity)}
            {bar.key === inProgress ? '*' : ''}
          </li>
        ))}
      </ol>
    </figure>
  );
}

function BarTable({
  view,
  inProgress,
  currency,
}: {
  view: CostView;
  inProgress: string | null;
  currency: Currency;
}) {
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">
        {M.title}, {rangeText(view.range)}
      </caption>
      <thead>
        <tr className="border-b border-border-strong text-left text-fg-muted">
          <th scope="col" className="py-2 font-semibold">
            {view.granularity === 'day' ? M.day : M.month}
          </th>
          <th scope="col" className="py-2 text-right font-semibold">
            {M.total}
          </th>
        </tr>
      </thead>
      <tbody>
        {[...view.bars].reverse().map((bar) => (
          <tr key={bar.key} className="border-b border-border text-fg">
            <th scope="row" className="py-2 text-left font-normal">
              {view.granularity === 'day' ? dayName(bar.key, true) : monthName(bar.key, 'year')}
              {bar.key === inProgress ? '*' : ''}
            </th>
            <td className="py-2 text-right tabular-nums">{money(bar.totalMinor, currency)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** "Add unit costs": the period's items used without a cost, each to its edit page. */
function UnpricedList({ companyId, view }: { companyId: CompanyId; view: CostView }) {
  const ids = view.unpricedIds;
  const list = useCardValue(
    useCallback(async (): Promise<Array<{ itemId: string; name: string | null }>> => {
      if (ids === null) {
        const rows = await costApi.unpricedItems(companyId, view.latestMonth);
        return rows.map((r) => ({ itemId: r.itemId, name: r.name }));
      }
      const shown = ids.slice(0, 20);
      const names = await costApi.itemNames(companyId, shown);
      return shown.map((itemId) => ({ itemId, name: names.get(itemId) ?? null }));
    }, [companyId, ids, view.latestMonth]),
    true,
  );
  const state = list.state;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-bold text-fg">{M.unpricedHeading}</h3>
      {state.status === 'loading' ? (
        <p className="text-fg-muted">Loading…</p>
      ) : state.status === 'error' ? (
        <Failed label={M.addCosts} onRetry={list.retry} />
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-control border border-border">
          {state.value.map((row) => (
            <li key={row.itemId}>
              <Link
                href={companyHref(companyId, 'editItem', { item: row.itemId })}
                className="flex min-h-11 items-center justify-between gap-3 px-3 text-fg hover:bg-surface-sunken"
              >
                <span className="min-w-0 truncate">{row.name ?? M.noName}</span>
                <span className="flex-none font-bold text-link">{M.addCosts}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface TopRow {
  itemId: string;
  name: string | null;
  usedCostMinor: number;
  used: number;
  unit: string;
  mixedUnits: boolean;
}

const fromRange = (item: ItemRange, name: string | null): TopRow => ({
  itemId: item.itemId,
  name,
  usedCostMinor: item.usedCostMinor,
  used: item.used,
  unit: item.unit,
  mixedUnits: item.mixedUnits,
});
const fromMonth = (row: CostRow): TopRow => ({
  itemId: row.itemId,
  name: row.name,
  usedCostMinor: row.month.usedCostMinor,
  used: row.month.used,
  unit: row.month.unit,
  mixedUnits: row.month.mixedUnits,
});

function TopItems({
  companyId,
  currency,
  view,
  failed,
  onRetry,
}: {
  companyId: CompanyId;
  currency: Currency;
  view: CostView | null;
  failed: boolean;
  onRetry: () => void;
}) {
  const [shown, setShown] = useState(TOP_SIZE);
  const [names, setNames] = useState<Map<string, string | null>>(new Map());
  const [monthPage, setMonthPage] = useState<{
    rows: TopRow[];
    next: DocumentSnapshot | null;
  } | null>(null);
  const [moreState, setMoreState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [showAll, setShowAll] = useState(false);
  const long = view !== null && view.items === null;

  // A short range: the items are known; their names are read as they come into view.
  const visible = useMemo(() => (view?.items ?? []).slice(0, shown), [view, shown]);
  useEffect(() => {
    const missing = visible.map((i) => i.itemId).filter((id) => !names.has(id));
    if (missing.length === 0) return;
    let live = true;
    costApi.itemNames(companyId, missing).then(
      (found) => {
        if (live) setNames((was) => new Map([...was, ...found]));
      },
      () => {
        if (live)
          setNames((was) => new Map([...was, ...missing.map((id): [string, null] => [id, null])]));
      },
    );
    return () => {
      live = false;
    };
  }, [companyId, visible, names]);

  // A long range: its latest month's top items, paged from the month documents.
  useEffect(() => {
    if (!long) return;
    let live = true;
    costApi.itemsByCost(companyId, view.latestMonth, TOP_SIZE).then(
      (page) => {
        if (live) setMonthPage({ rows: page.rows.map(fromMonth), next: page.next });
      },
      () => {
        if (live) setMoreState('error');
      },
    );
    return () => {
      live = false;
    };
  }, [companyId, long, view?.latestMonth]);

  const rows: TopRow[] = long
    ? (monthPage?.rows ?? [])
    : visible.map((item) => fromRange(item, names.get(item.itemId) ?? null));
  const namesReady = long || visible.every((item) => names.has(item.itemId));
  const hasMore = long ? monthPage?.next != null : (view?.items?.length ?? 0) > shown;
  const top = rows[0]?.usedCostMinor ?? 1;
  const title =
    view === null ? null : long ? monthName(view.latestMonth, 'year') : rangeText(view.range);

  const more = () => {
    setShowAll(true);
    if (!long) {
      setShown((n) => n + MORE_SIZE);
      return;
    }
    if (monthPage?.next == null) return;
    setMoreState('loading');
    costApi.itemsByCost(companyId, view.latestMonth, MORE_SIZE, monthPage.next).then(
      (page) => {
        setMonthPage((was) => ({
          rows: [...(was?.rows ?? []), ...page.rows.map(fromMonth)],
          next: page.next,
        }));
        setMoreState('idle');
      },
      () => {
        setMoreState('error');
      },
    );
  };

  return (
    <section aria-labelledby="dashboard-top" className={CARD}>
      <div className="flex flex-col gap-0.5">
        <h2 id="dashboard-top" className="text-lg font-extrabold tracking-tight text-fg">
          {M.topTitle}
        </h2>
        {view === null || title === null ? null : (
          <p className="text-sm text-fg-muted">
            {coverageText(title, view.coverage.unpriced, view.coverage.changed)}
          </p>
        )}
        {long ? (
          <p className="text-sm text-fg-muted">
            A period this long shows its latest month’s top items.
          </p>
        ) : null}
      </div>
      {failed ? (
        <Failed label={M.topTitle} onRetry={onRetry} />
      ) : view === null || !namesReady || (long && monthPage === null && moreState !== 'error') ? (
        <div aria-hidden="true" className="h-40 animate-pulse rounded-control bg-surface-sunken" />
      ) : rows.length === 0 ? (
        <p className="text-fg-muted">
          {moreState === 'error' ? CARD_MESSAGES.failed : M.noneThisPeriod}
        </p>
      ) : (
        <>
          <ol className="flex flex-col gap-3">
            {rows.map((row, i) => (
              <li
                key={row.itemId}
                className={`${i >= PHONE_ROWS && i < TOP_SIZE && !showAll ? 'hidden sm:grid' : 'grid'} grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1`}
              >
                <div className="flex min-w-0 flex-col">
                  <Link
                    href={companyHref(companyId, 'item', { item: row.itemId })}
                    className="truncate font-semibold text-fg underline-offset-2 hover:underline"
                  >
                    {row.name ?? M.noName}
                  </Link>
                  <span className="text-sm text-fg-muted">
                    {usedText(row.used, row.unit, row.mixedUnits)}
                  </span>
                </div>
                <span className="font-bold text-fg tabular-nums">
                  {money(row.usedCostMinor, currency)}
                </span>
                <div aria-hidden="true" className="col-span-2 h-2 rounded-full bg-surface-sunken">
                  <div
                    className="chart-grow-x h-2 rounded-full bg-attention"
                    style={{
                      width: `${String(Math.max(2, Math.round((100 * row.usedCostMinor) / top)))}%`,
                      animationDelay: `${String(Math.min(i, TOP_SIZE) * STAGGER_MS)}ms`,
                    }}
                  />
                </div>
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap items-center gap-2">
            {!showAll && rows.length > PHONE_ROWS ? (
              <button
                type="button"
                onClick={() => {
                  setShowAll(true);
                }}
                className="inline-flex min-h-11 items-center rounded-full border border-border-strong px-4 text-sm font-bold text-fg hover:bg-surface-sunken sm:hidden"
              >
                {M.showAll}
              </button>
            ) : null}
            {hasMore ? (
              <button
                type="button"
                disabled={moreState === 'loading'}
                onClick={more}
                className="inline-flex min-h-11 items-center rounded-full px-2 font-bold text-link hover:bg-surface-sunken"
              >
                {rows.length <= TOP_SIZE ? M.seeEvery : M.showMore}
              </button>
            ) : null}
            {moreState === 'error' && rows.length > 0 ? (
              <p className="text-sm text-fg-muted">{CARD_MESSAGES.failed}</p>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
