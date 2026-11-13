import {
  formatMoney,
  formatQuantity,
  type Currency,
  type ItemDoc,
  type ReferenceKind,
  type ShownCustomValue,
} from '@pilotbin/shared';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { formatShortDate } from '../../../lib/format/dates';
import type { ReferenceNames } from '../queries/reference-names';
import { OrderLinkText } from './order-link';

const KINDS: Array<[ReferenceKind, 'categoryId' | 'supplierId' | 'locationId', string]> = [
  ['category', 'categoryId', 'Category'],
  ['supplier', 'supplierId', 'Supplier'],
  ['location', 'locationId', 'Location'],
];

/**
 * The item's details as a two-column table (slice D, D-099): label and value on one row at every
 * width, a thin divider between rows, each row at least 44 px. Labels are smaller and muted
 * (still AA); values darker and a little heavier, wrapping within their own column (long words
 * and links break). A field with no value is left out (D-119; it was a muted "Not set", and an
 * empty custom field "—"); Edit still shows every field. Decimals live in Edit, not here. Custom
 * fields are more rows. "Added" is always set.
 */
export function ItemDetails({
  item,
  shown,
  names,
  timeZone,
  unitCost = null,
  qr = null,
}: {
  item: ItemDoc;
  shown: ShownCustomValue[];
  names: ReferenceNames | null;
  timeZone: string | null;
  /**
   * The Unit cost row (D-136), or null for none: managers always (an empty cost reads "—", with
   * Edit when they can edit); employees only while "See item costs" is on and there is a cost.
   * The caller decides who sees it; this only shows it.
   */
  unitCost?: { minor: number | null; currency: Currency; editHref: string | null } | null;
  /** The QR code row's content (D-179 follow-up), or null for none. */
  qr?: ReactNode;
}) {
  const amount = (value: number) => `${formatQuantity(value, item.precision)} ${item.unit}`;
  return (
    // D-129: the heading above a white card, as on Home.
    <section aria-labelledby="details-heading" className="flex flex-col gap-3">
      <h2 id="details-heading" className="text-lg font-extrabold tracking-tight text-fg">
        Details
      </h2>
      <dl className="flex flex-col divide-y divide-border rounded-card border border-border bg-surface px-4 py-1 shadow-sm">
        {/* D-129 (owner): the SKU is here, not under the name. */}
        {item.sku !== undefined ? <Row label="SKU">{item.sku}</Row> : null}
        {/* D-119: an unset field is left out; Edit still shows every field. */}
        {KINDS.map(([kind, field, label]) => {
          const ref = item[field];
          if (ref === null) return null;
          const entry = names?.[kind][ref];
          return (
            <Row key={kind} label={label}>
              {entry === undefined
                ? '…'
                : `${entry.name}${entry.status === 'archived' ? ' (archived)' : ''}`}
            </Row>
          );
        })}
        {item.orderLink !== undefined ? (
          <Row label="Order link">
            <OrderLinkText orderLink={item.orderLink} />
          </Row>
        ) : null}
        {qr !== null ? (
          <Row label="QR code" top>
            {qr}
          </Row>
        ) : null}
        {item.minQuantity !== null ? <Row label="Minimum">{amount(item.minQuantity)}</Row> : null}
        {unitCost === null ? null : (
          <Row label="Unit cost">
            {unitCost.minor !== null ? (
              `${formatMoney(unitCost.minor, unitCost.currency)} per ${item.unit}`
            ) : (
              <span className="inline-flex flex-wrap items-baseline gap-x-3">
                <span>
                  <span aria-hidden="true">—</span>
                  <span className="sr-only">None</span>
                </span>
                {unitCost.editHref === null ? null : (
                  <Link
                    href={unitCost.editHref}
                    aria-label="Edit the unit cost"
                    className="inline-flex min-h-11 items-center font-semibold text-link underline underline-offset-2"
                  >
                    Edit
                  </Link>
                )}
              </span>
            )}
          </Row>
        )}
        {item.description !== undefined ? (
          <Row label="Description">
            <span className="whitespace-pre-line">{item.description}</span>
          </Row>
        ) : null}
        {/* The custom fields under the description, in order (D-115); an empty one is left out,
            "all items" fields too (D-119, amending D-115's "—"). */}
        {shown.flatMap((value) =>
          value.value === undefined
            ? []
            : [
                <Row key={value.fieldId} label={value.label}>
                  {customText(value)}
                </Row>,
              ],
        )}
        <Row label="Added">
          {formatShortDate(item.createdAt.toMillis(), timeZone)}
          {item.createdByName !== '' ? ` by ${item.createdByName}` : ''}
        </Row>
      </dl>
    </section>
  );
}

/** `top`: the label at the value's top, for a value with no text line (the QR code). */
function Row({
  label,
  top = false,
  children,
}: {
  label: string;
  top?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={`grid min-h-11 grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)] ${top ? 'items-start' : 'items-baseline'} gap-x-4 py-2.5 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]`}
    >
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
