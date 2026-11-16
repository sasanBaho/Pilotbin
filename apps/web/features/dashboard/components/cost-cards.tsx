'use client';

import type { CompanyId, Currency } from '@pilotbin/shared';
import type { DocumentSnapshot } from 'firebase/firestore';
import Link from 'next/link';
import { useCallback, useId, useState } from 'react';

import { companyHref } from '../../../lib/routes/company-href';
import {
  chartLabel,
  chartMonths,
  changeText,
  COST_MESSAGES as M,
  coverageText,
  defaultMonth,
  inProgressText,
  money,
  monthName,
  partialText,
  usedText,
  wholeMoney,
} from '../cost-text';
import { costApi, type CostRow, type MonthCoverage } from '../queries/cost-queries';
import { useCardValue, type CardState } from '../queries/use-card-value';
import { CARD_MESSAGES, RetryButton } from './dashboard-card';

/** Bars start this far apart (ms), so they grow one after another. */
export const STAGGER_MS = 30;
/** The chart's bar area, in px: the tallest bar fills it. */
const BAR_AREA_PX = 160;
const TOP_SIZE = 10;
const MORE_SIZE = 20;
/** On a phone, Top items shows this many until "Show all 10". */
const PHONE_ROWS = 5;

const CARD = 'flex min-w-0 flex-col gap-4 rounded-card border border-border bg-surface p-4 sm:p-5';

/**
 * Material costs and Top items by cost (D-195 v1), managers only: the page renders neither for an
 * employee, and the rules refuse them `usageMonths` anyway. One month picker drives both.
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
  const { months, current } = chartMonths(nowMs, timeZone);
  const [selected, setSelected] = useState(() => defaultMonth(months));
  const key = months.join(',');
  const totals = useCardValue(
    useCallback(() => costApi.monthTotals(companyId, key.split(',')), [companyId, key]),
    true,
  );
  const coverage = useCardValue(
    useCallback(() => costApi.monthCoverage(companyId, selected), [companyId, selected]),
    true,
  );
  return (
    <>
      <MaterialCosts
        companyId={companyId}
        currency={currency}
        months={months}
        current={current}
        selected={selected}
        onSelect={setSelected}
        totals={totals}
        coverage={coverage.state}
      />
      <TopItems
        key={selected}
        companyId={companyId}
        currency={currency}
        month={selected}
        coverage={coverage.state}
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

function MaterialCosts({
  companyId,
  currency,
  months,
  current,
  selected,
  onSelect,
  totals,
  coverage,
}: {
  companyId: CompanyId;
  currency: Currency;
  months: string[];
  current: string;
  selected: string;
  onSelect: (month: string) => void;
  totals: ReturnType<typeof useCardValue<number[]>>;
  coverage: CardState<MonthCoverage>;
}) {
  const pickerId = useId();
  const [view, setView] = useState<'chart' | 'table'>('chart');
  // Back to the chart replays its growth, as a fresh load does.
  const [run, setRun] = useState(0);
  const [listOpen, setListOpen] = useState(false);

  const state = totals.state;
  const values = state.status === 'ready' ? state.value : null;
  const index = months.indexOf(selected);
  const total = values?.[index] ?? 0;
  const previous = values?.[index - 1] ?? null;
  const previousMonth = months[index - 1];
  const allZero = values !== null && values.every((v) => v === 0);
  const partial =
    coverage.status === 'ready' && coverage.value.unpriced > 0 ? coverage.value : null;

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

  return (
    <section aria-labelledby="dashboard-costs" className={CARD}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="dashboard-costs" className="text-sm font-semibold text-fg-muted">
            {M.title}
          </h2>
          {values === null ? null : (
            <>
              <p className="text-3xl font-extrabold tracking-tight text-fg tabular-nums">
                {money(total, currency)}
                <span className="sr-only"> in {monthName(selected, 'year')}</span>
              </p>
              {previous === null || previousMonth === undefined ? null : (
                <p className="w-fit rounded-full bg-tint px-3 py-1 text-sm font-semibold text-tint-fg">
                  {changeText(total, previous, previousMonth, currency)}
                </p>
              )}
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={pickerId} className="sr-only">
            {M.month}
          </label>
          <select
            id={pickerId}
            value={selected}
            onChange={(event) => {
              setListOpen(false);
              onSelect(event.target.value);
            }}
            className="min-h-11 rounded-control border border-control-border bg-surface px-3 font-semibold text-fg"
          >
            {[...months].reverse().map((m) => (
              <option key={m} value={m}>
                {monthName(m, 'year')}
                {m === current ? ' *' : ''}
              </option>
            ))}
          </select>
          <div
            role="group"
            aria-label="Show as"
            className="inline-flex rounded-full border border-border-strong p-0.5"
          >
            {(['chart', 'table'] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => {
                  if (v === 'chart' && view !== 'chart') setRun((n) => n + 1);
                  setView(v);
                }}
                className={`min-h-10 min-w-11 rounded-full px-3 text-sm font-bold ${
                  view === v ? 'bg-primary text-on-primary' : 'text-fg hover:bg-surface-sunken'
                }`}
              >
                {v === 'chart' ? M.chart : M.table}
              </button>
            ))}
          </div>
        </div>
      </div>

      {state.status === 'loading' ? (
        <div aria-hidden="true" className="h-56 animate-pulse rounded-control bg-surface-sunken" />
      ) : state.status === 'error' ? (
        <Failed label={M.title} onRetry={totals.retry} />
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
      ) : view === 'chart' ? (
        <Chart
          key={run}
          months={months}
          totals={state.value}
          current={current}
          selected={selected}
          currency={currency}
        />
      ) : (
        <MonthTable
          months={months}
          totals={state.value}
          current={current}
          selected={selected}
          currency={currency}
        />
      )}

      {values === null || allZero ? null : (
        <p className="text-xs text-fg-muted">{inProgressText(current, currency)}</p>
      )}

      {partial === null || allZero ? null : (
        <div className="flex flex-col gap-1 rounded-control bg-low-bg p-3 text-sm text-low-fg">
          <p>
            {partialText(partial.unpriced, partial.changed, selected)} {toggle}
          </p>
        </div>
      )}
      {listOpen ? <UnpricedList companyId={companyId} month={selected} /> : null}
    </section>
  );
}

/** The bar chart: 12 months, the selected one tangerine, this month's a dashed outline. */
function Chart({
  months,
  totals,
  current,
  selected,
  currency,
}: {
  months: string[];
  totals: number[];
  current: string;
  selected: string;
  currency: Currency;
}) {
  const max = Math.max(1, ...totals);
  return (
    <figure className="flex flex-col gap-1">
      <div
        role="img"
        aria-label={chartLabel(months, totals, current, currency)}
        className="relative"
      >
        {/* Light gridlines across the bar area. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col justify-between"
          style={{ height: BAR_AREA_PX }}
        >
          {[0, 1, 2, 3].map((line) => (
            <div key={line} className="border-t border-border" />
          ))}
        </div>
        <ol aria-hidden="true" className="relative grid grid-cols-12 items-end gap-1 sm:gap-2">
          {months.map((m, i) => {
            const value = totals[i] ?? 0;
            const height = value <= 0 ? 0 : Math.max(2, Math.round((BAR_AREA_PX * value) / max));
            const isSelected = m === selected;
            const inProgress = m === current;
            const delay = { animationDelay: `${String(i * STAGGER_MS)}ms` };
            return (
              <li key={m} className="flex min-w-0 flex-col items-center justify-end gap-1">
                <span
                  className={`chart-fade-in text-[11px] whitespace-nowrap tabular-nums ${
                    isSelected ? 'block font-bold text-fg' : 'hidden text-fg-muted sm:block'
                  }`}
                  style={{ animationDelay: `${String(i * STAGGER_MS + 350)}ms` }}
                >
                  {wholeMoney(value, currency)}
                </span>
                <div
                  data-month={m}
                  className={`chart-grow-y w-full max-w-10 rounded-t-[4px] ${
                    isSelected
                      ? 'bg-attention'
                      : inProgress
                        ? 'border-2 border-b-0 border-dashed border-control-border'
                        : 'bg-control-border'
                  }`}
                  style={{ height, ...delay }}
                />
              </li>
            );
          })}
        </ol>
      </div>
      <ol
        aria-hidden="true"
        className="grid grid-cols-12 gap-1 border-t border-border-strong pt-1 sm:gap-2"
      >
        {months.map((m) => (
          <li
            key={m}
            className={`text-center text-[11px] ${m === selected ? 'font-bold text-fg' : 'text-fg-muted'}`}
          >
            {monthName(m, 'short')}
            {m === current ? '*' : ''}
          </li>
        ))}
      </ol>
    </figure>
  );
}

function MonthTable({
  months,
  totals,
  current,
  selected,
  currency,
}: {
  months: string[];
  totals: number[];
  current: string;
  selected: string;
  currency: Currency;
}) {
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{M.title} by month</caption>
      <thead>
        <tr className="border-b border-border-strong text-left text-fg-muted">
          <th scope="col" className="py-2 font-semibold">
            {M.month}
          </th>
          <th scope="col" className="py-2 text-right font-semibold">
            {M.total}
          </th>
        </tr>
      </thead>
      <tbody>
        {[...months].reverse().map((m) => {
          const i = months.indexOf(m);
          return (
            <tr
              key={m}
              className={`border-b border-border ${m === selected ? 'font-bold text-fg' : 'text-fg'}`}
            >
              <th scope="row" className="py-2 text-left font-[inherit]">
                {monthName(m, 'year')}
                {m === current ? '*' : ''}
              </th>
              <td className="py-2 text-right tabular-nums">{money(totals[i] ?? 0, currency)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** "Add unit costs": the month's items used without a cost, each to its edit page. */
function UnpricedList({ companyId, month }: { companyId: CompanyId; month: string }) {
  const list = useCardValue(
    useCallback(() => costApi.unpricedItems(companyId, month), [companyId, month]),
    true,
  );
  const state = list.state;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-bold text-fg">{M.unpricedHeading(monthName(month))}</h3>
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

function TopItems({
  companyId,
  currency,
  month,
  coverage,
}: {
  companyId: CompanyId;
  currency: Currency;
  month: string;
  coverage: CardState<MonthCoverage>;
}) {
  const first = useCardValue(
    useCallback(() => costApi.itemsByCost(companyId, month, TOP_SIZE), [companyId, month]),
    true,
  );
  const [more, setMore] = useState<{ rows: CostRow[]; next: DocumentSnapshot | null } | null>(null);
  const [moreState, setMoreState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [showAll, setShowAll] = useState(false);
  const state = first.state;

  const loadMore = (after: DocumentSnapshot | null) => {
    setMoreState('loading');
    costApi.itemsByCost(companyId, month, MORE_SIZE, after).then(
      (page) => {
        setMore((was) => ({ rows: [...(was?.rows ?? []), ...page.rows], next: page.next }));
        setMoreState('idle');
      },
      () => {
        setMoreState('error');
      },
    );
  };

  const rows = state.status === 'ready' ? [...state.value.rows, ...(more?.rows ?? [])] : [];
  const top = rows[0]?.month.usedCostMinor ?? 1;
  const next = more === null ? (state.status === 'ready' ? state.value.next : null) : more.next;

  return (
    <section aria-labelledby="dashboard-top" className={CARD}>
      <div className="flex flex-col gap-0.5">
        <h2 id="dashboard-top" className="text-lg font-extrabold tracking-tight text-fg">
          {M.topTitle}
        </h2>
        {coverage.status === 'ready' ? (
          <p className="text-sm text-fg-muted">
            {coverageText(month, coverage.value.unpriced, coverage.value.changed)}
          </p>
        ) : null}
      </div>
      {state.status === 'loading' ? (
        <div aria-hidden="true" className="h-40 animate-pulse rounded-control bg-surface-sunken" />
      ) : state.status === 'error' ? (
        <Failed label={M.topTitle} onRetry={first.retry} />
      ) : rows.length === 0 ? (
        <p className="text-fg-muted">{M.noneThisMonth}</p>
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
                    {usedText(row.month.used, row.month.unit, row.month.mixedUnits)}
                  </span>
                </div>
                <span className="font-bold text-fg tabular-nums">
                  {money(row.month.usedCostMinor, currency)}
                </span>
                <div aria-hidden="true" className="col-span-2 h-2 rounded-full bg-surface-sunken">
                  <div
                    className="chart-grow-x h-2 rounded-full bg-attention"
                    style={{
                      width: `${String(Math.max(2, Math.round((100 * row.month.usedCostMinor) / top)))}%`,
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
            {next === null ? null : (
              <button
                type="button"
                disabled={moreState === 'loading'}
                onClick={() => {
                  setShowAll(true);
                  loadMore(next);
                }}
                className="inline-flex min-h-11 items-center rounded-full px-2 font-bold text-link hover:bg-surface-sunken"
              >
                {more === null ? M.seeEvery(monthName(month)) : M.showMore}
              </button>
            )}
            {moreState === 'error' ? (
              <p className="text-sm text-fg-muted">{CARD_MESSAGES.failed}</p>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
