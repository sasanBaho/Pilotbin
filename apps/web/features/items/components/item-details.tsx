import {
  formatQuantity,
  type ItemDoc,
  type ReferenceKind,
  type ShownCustomValue,
} from '@pilotbin/shared';
import type { ReactNode } from 'react';

import { formatShortDate } from '../../../lib/format/dates';
import type { ReferenceNames } from '../queries/reference-names';
import { OrderLinkText } from './order-link';

export const DETAILS_MESSAGES = {
  notSet: 'Not set',
  noMinimumHint: 'Low stock isn’t tracked for this item.',
} as const;

const KINDS: Array<[ReferenceKind, 'categoryId' | 'supplierId' | 'locationId', string]> = [
  ['category', 'categoryId', 'Category'],
  ['supplier', 'supplierId', 'Supplier'],
  ['location', 'locationId', 'Location'],
];

/**
 * The item's details as a two-column table (slice D, D-099): label and value on one row at every
 * width, a thin divider between rows, each row at least 44 px. Labels are smaller and muted
 * (still AA); values darker and a little heavier, wrapping within their own column (long words
 * and links break). An empty value is a muted "Not set": an unset minimum or reorder level is
 * never shown as a quantity. Decimals live in Edit, not here. Custom fields are more rows.
 */
export function ItemDetails({
  item,
  shown,
  names,
  isManager,
  timeZone,
}: {
  item: ItemDoc;
  shown: ShownCustomValue[];
  names: ReferenceNames | null;
  isManager: boolean;
  timeZone: string | null;
}) {
  const amount = (value: number) => `${formatQuantity(value, item.precision)} ${item.unit}`;
  return (
    <section
      aria-labelledby="details-heading"
      className="flex flex-col rounded-card border border-border bg-surface px-5 pt-4 pb-1"
    >
      <h2 id="details-heading" className="pb-2 text-xl font-bold text-fg">
        Details
      </h2>
      <dl className="flex flex-col divide-y divide-border border-t border-border">
        {KINDS.map(([kind, field, label]) => {
          const ref = item[field];
          const entry = ref === null ? undefined : names?.[kind][ref];
          return (
            <Row key={kind} label={label}>
              {ref === null ? (
                <NotSet />
              ) : entry === undefined ? (
                '…'
              ) : (
                `${entry.name}${entry.status === 'archived' ? ' (archived)' : ''}`
              )}
            </Row>
          );
        })}
        <Row label="Order link">
          {item.orderLink === undefined ? <NotSet /> : <OrderLinkText orderLink={item.orderLink} />}
        </Row>
        <Row label="Minimum">
          {item.minQuantity === null ? (
            <>
              <NotSet />
              {isManager ? (
                <span className="block text-sm font-normal text-fg-muted">
                  {DETAILS_MESSAGES.noMinimumHint}
                </span>
              ) : null}
            </>
          ) : (
            amount(item.minQuantity)
          )}
        </Row>
        <Row label="Reorder up to">
          {item.reorderTarget === undefined ? <NotSet /> : amount(item.reorderTarget)}
        </Row>
        {item.description !== undefined ? (
          <Row label="Description">
            <span className="whitespace-pre-line">{item.description}</span>
          </Row>
        ) : null}
        {/* D-115: the custom fields under the description, in order; an empty "all" field "—". */}
        {shown.map((value) => (
          <Row key={value.fieldId} label={value.label}>
            {value.value === undefined ? (
              <>
                <span aria-hidden="true" className="font-normal text-fg-muted">
                  —
                </span>
                <span className="sr-only">Not filled in</span>
              </>
            ) : (
              customText(value)
            )}
          </Row>
        ))}
        <Row label="Added">
          {formatShortDate(item.createdAt.toMillis(), timeZone)}
          {item.createdByName !== '' ? ` by ${item.createdByName}` : ''}
        </Row>
      </dl>
    </section>
  );
}

function NotSet() {
  return <span className="font-normal text-fg-muted">{DETAILS_MESSAGES.notSet}</span>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-h-11 grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)] items-baseline gap-x-4 py-2.5 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
      <dt className="text-sm font-medium break-words text-fg-muted">{label}</dt>
      <dd className="min-w-0 font-medium [overflow-wrap:anywhere] text-fg">{children}</dd>
    </div>
  );
}

/** A custom value as text; an archived option says so (D-072). */
function customText(value: ShownCustomValue): string {
  if (value.option !== undefined) {
    return `${value.option.label}${value.option.archived ? ' (archived)' : ''}`;
  }
  const raw = value.value;
  if (typeof raw === 'boolean') return raw ? 'Yes' : 'No';
  if (typeof raw === 'number') return formatQuantity(raw, 6);
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'object' && raw !== null && 'toMillis' in raw) {
    // A calendar date, stored as UTC midnight (D-080): shown as that date, in any time zone.
    return formatShortDate((raw as { toMillis(): number }).toMillis(), 'UTC');
  }
  return '';
}
