'use client';

import {
  formatQuantity,
  roundToPrecision,
  type CompanyId,
  type ItemDoc,
  type Precision,
  type UsagePeriod,
} from '@pilotbin/shared';

import { Fragment } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { formatShortDate } from '../../../lib/format/dates';
import { useItemUsage } from '../queries/use-item-usage';

export const USAGE_MESSAGES = {
  failed: "We couldn't load usage. Check your connection and try again.",
  corrections: 'Earlier months can change when a correction is made.',
  notYet: 'Usage counts changes from the next stock change.',
  from: (date: string) => `Usage counts changes from ${date}.`,
} as const;

/** The counted part of each total (D-109): countedLower is inside Used, countedHigher in Received. */
const COUNTED = { used: 'countedLower', received: 'countedHigher' } as const;

const PERIODS: Array<[UsagePeriod, string]> = [
  ['thisMonth', 'This month'],
  ['lastMonth', 'Last month'],
  ['thisYear', 'This year'],
];

/**
 * The item's usage (D-101): Used (every decrease) and Received (every increase), with corrections
 * applied in the corrected movement's period, for this month, last month and this year in the
 * company's time zone. A table at every width; two notes under it: that earlier months can
 * change with a correction, and, for an item older than usage itself, from when it counts.
 *
 * Under Used and under Received, "of which counted" (D-109): the part of that total that came
 * from answering a confirm request with a different count. It is already inside the total, never
 * added to it, and its row shows only when some period has one (a period without one shows
 * none); it is said in words, with the same amounts as the totals.
 */
export function UsageCard({
  companyId,
  itemId,
  item,
  timeZone,
}: {
  companyId: CompanyId;
  itemId: string;
  item: Pick<ItemDoc, 'unit' | 'precision' | 'quantity' | 'createdAt' | 'usageFrom'>;
  timeZone: string;
}) {
  // A stock change on the page changes the quantity: read the totals again.
  const { usage, reload } = useItemUsage(companyId, itemId, timeZone, item.quantity);
  const amount = (value: number) =>
    `${formatQuantity(roundToPrecision(value, item.precision as Precision), item.precision)} ${item.unit}`;
  const since =
    item.usageFrom === undefined
      ? USAGE_MESSAGES.notYet
      : item.usageFrom.toMillis() > item.createdAt.toMillis()
        ? USAGE_MESSAGES.from(formatShortDate(item.usageFrom.toMillis(), timeZone))
        : null;

  return (
    // D-128: the heading above a white card, as on Home; the totals read as three columns.
    <section aria-labelledby="usage-heading" className="flex flex-col gap-3">
      <h2 id="usage-heading" className="text-lg font-extrabold tracking-tight text-fg">
        Usage
      </h2>
      <div className="flex flex-col gap-3 rounded-card border border-border bg-surface px-4 py-3 shadow-sm">
        {usage.state === 'error' ? (
          <div className="flex flex-col items-start gap-2">
            <FormAlert tone="error">{USAGE_MESSAGES.failed}</FormAlert>
            <Button variant="secondary" className="sm:w-auto" onClick={reload}>
              Try again
            </Button>
          </div>
        ) : (
          <table className="w-full table-fixed border-collapse text-left">
            <caption className="sr-only">Used and received, by period</caption>
            <thead>
              <tr>
                <td className="w-[4.75rem] py-2 sm:w-24" />
                {PERIODS.map(([, label]) => (
                  <th
                    key={label}
                    scope="col"
                    className="py-2 pl-2 text-right text-xs font-semibold text-fg-muted sm:text-sm"
                  >
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody aria-busy={usage.state === 'loading'}>
              {(['used', 'received'] as const).map((kind) => {
                const counted = COUNTED[kind];
                const anyCounted =
                  usage.state === 'ready' &&
                  PERIODS.some(([period]) => usage.totals[period][counted] > 0);
                return (
                  <Fragment key={kind}>
                    <tr>
                      <th
                        scope="row"
                        className={`text-sm font-medium text-fg-muted ${kind === 'used' ? 'pb-1' : 'pb-2'}`}
                      >
                        {kind === 'used' ? 'Used' : 'Received'}
                      </th>
                      {PERIODS.map(([period]) => (
                        <td
                          key={period}
                          className={`pl-2 text-right [overflow-wrap:anywhere] tabular-nums ${
                            kind === 'used'
                              ? 'pb-1 text-xl font-extrabold tracking-tight text-fg'
                              : 'pb-2 text-sm font-bold text-success-fg'
                          }`}
                        >
                          {usage.state === 'ready' ? (
                            amount(usage.totals[period][kind])
                          ) : (
                            <span
                              aria-hidden="true"
                              className="inline-block h-4 w-12 rounded bg-surface-sunken"
                            />
                          )}
                        </td>
                      ))}
                    </tr>
                    {anyCounted ? (
                      <tr>
                        <th scope="row" className="pb-2 pl-2 text-xs font-normal text-fg-muted">
                          of which counted
                        </th>
                        {PERIODS.map(([period]) => {
                          const value = usage.totals[period][counted];
                          return (
                            <td
                              key={period}
                              className="pb-2 pl-2 text-right text-xs [overflow-wrap:anywhere] text-fg-muted tabular-nums"
                            >
                              {value > 0 ? amount(value) : <span className="sr-only">none</span>}
                            </td>
                          );
                        })}
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
        {usage.state === 'loading' ? (
          <p role="status" className="sr-only">
            Loading usage…
          </p>
        ) : null}
        <div className="flex flex-col gap-0.5 border-t border-border pt-2 text-xs text-fg-muted">
          <p>{USAGE_MESSAGES.corrections}</p>
          {since === null ? null : <p>{since}</p>}
        </div>
      </div>
    </section>
  );
}
