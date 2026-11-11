'use client';

import type { CompanyId } from '@pilotbin/shared';

import { useCompanyEntitlement } from '../../company/entitlement-context';
import { useUsage } from '../../members/queries/use-invites';
import { USAGE_MESSAGES as M, usageRows, type UsageRow } from '../billing-text';

/**
 * The billing page's usage against the plan's limits (D-178 slice 6): items, team members
 * (pending invites hold a place) and file storage. Live counts from meta/usage (managers may read
 * it), limits from getEntitlement. Nothing until both are there.
 */
export function UsageCard({ companyId }: { companyId: CompanyId }) {
  const { entitlement } = useCompanyEntitlement();
  const usage = useUsage(companyId, true);
  const limits = entitlement.state === 'ready' ? entitlement.value.plan?.limits : undefined;
  if (usage === null || limits === undefined) return null;
  const rows = usageRows(usage, limits);
  if (rows.length === 0) return null;
  return (
    <section
      aria-labelledby="billing-usage"
      className="flex flex-col gap-4 rounded-card border border-border bg-surface p-5"
    >
      <h2 id="billing-usage" className="text-sm font-semibold text-fg-muted">
        {M.title}
      </h2>
      <ul className="flex flex-col gap-4">
        {rows.map((row) => (
          <Meter key={row.key} row={row} />
        ))}
      </ul>
    </section>
  );
}

function Meter({ row }: { row: UsageRow }) {
  const percent = row.limit === 0 ? 100 : Math.min(100, Math.round((row.used / row.limit) * 100));
  const full = row.used >= row.limit;
  const near = !full && percent >= 90;
  return (
    <li className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="font-semibold text-fg">{row.label}</span>
        <span className="text-fg">{row.text}</span>
      </div>
      <div
        role="meter"
        aria-label={row.label}
        aria-valuemin={0}
        aria-valuemax={row.limit}
        aria-valuenow={Math.min(row.used, row.limit)}
        aria-valuetext={row.text}
        className="h-2 w-full overflow-hidden rounded-full bg-border"
      >
        <div
          className={`h-full rounded-full ${full ? 'bg-danger' : near ? 'bg-warning-fg' : 'bg-primary'}`}
          style={{ width: `${String(percent)}%` }}
        />
      </div>
      {row.note === undefined && !full ? null : (
        <p className={`text-sm ${full ? 'font-semibold text-fg' : 'text-fg-muted'}`}>
          {[row.note, full ? M.full : undefined].filter(Boolean).join(' ')}
        </p>
      )}
    </li>
  );
}
