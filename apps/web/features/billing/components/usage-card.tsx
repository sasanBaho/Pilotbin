'use client';

import type { CompanyId } from '@pilotbin/shared';

import { useCompanyEntitlement } from '../../company/entitlement-context';
import { useUsage } from '../../members/queries/use-invites';
import { USAGE_MESSAGES as M, usageRows, type UsageRow } from '../billing-text';

/** Where "Upgrade to add more" goes: the plan cards on this page, or the portal's plan change. */
export type UpgradeTarget = { href: string } | { onClick: () => void } | null;

/** From this share of a limit the meter turns to the warning colour (D-178 follow-up). */
export const WARN_AT_PERCENT = 80;

/**
 * The billing page's usage against the plan's limits (D-178 slice 6; compact since the
 * redesign): items, team members (pending invites hold a place) and file storage, each "6 of 7"
 * with a meter, neutral until 80%, then the warning colour; at the limit, "Upgrade to add more".
 * Live counts from meta/usage (managers may read it), limits from getEntitlement.
 */
export function UsageCard({
  companyId,
  upgrade,
}: {
  companyId: CompanyId;
  upgrade: UpgradeTarget;
}) {
  const { entitlement } = useCompanyEntitlement();
  const usage = useUsage(companyId, true);
  const limits = entitlement.state === 'ready' ? entitlement.value.plan?.limits : undefined;
  if (usage === null || limits === undefined) return null;
  const rows = usageRows(usage, limits);
  if (rows.length === 0) return null;
  return (
    <section
      aria-labelledby="billing-usage"
      className="flex flex-col gap-3 rounded-card border border-border bg-surface p-5 sm:p-6"
    >
      <h2 id="billing-usage" className="text-sm font-semibold text-fg-muted">
        {M.title}
      </h2>
      <ul className="flex flex-col gap-3">
        {rows.map((row) => (
          <Meter key={row.key} row={row} upgrade={upgrade} />
        ))}
      </ul>
    </section>
  );
}

function Meter({ row, upgrade }: { row: UsageRow; upgrade: UpgradeTarget }) {
  const percent = row.limit === 0 ? 100 : Math.min(100, Math.round((row.used / row.limit) * 100));
  const full = row.used >= row.limit;
  const warn = percent >= WARN_AT_PERCENT;
  const link = 'font-semibold text-link underline underline-offset-2';
  return (
    <li className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-semibold text-fg">{row.label}</span>
        <span className="text-sm font-semibold whitespace-nowrap text-fg">{row.text}</span>
      </div>
      <div
        role="meter"
        aria-label={row.label}
        aria-valuemin={0}
        aria-valuemax={row.limit}
        aria-valuenow={Math.min(row.used, row.limit)}
        aria-valuetext={row.text}
        className="h-1.5 w-full overflow-hidden rounded-full bg-border"
      >
        <div
          className={`h-full rounded-full ${warn ? 'bg-warning-fg' : 'bg-fg-muted'}`}
          style={{ width: `${String(percent)}%` }}
        />
      </div>
      {row.note === undefined && !(full && upgrade !== null) ? null : (
        <p className="text-sm text-fg-muted">
          {row.note}
          {row.note !== undefined && full && upgrade !== null ? ' ' : null}
          {!full || upgrade === null ? null : 'href' in upgrade ? (
            <a className={link} href={upgrade.href}>
              {M.upgrade}
            </a>
          ) : (
            <button type="button" className={link} onClick={upgrade.onClick}>
              {M.upgrade}
            </button>
          )}
        </p>
      )}
    </li>
  );
}
