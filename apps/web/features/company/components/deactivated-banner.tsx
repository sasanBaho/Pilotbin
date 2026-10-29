'use client';

import type { CompanyId, MemberRole } from '@pilotbin/shared';
import { useState } from 'react';

import { Button } from '../../../components/ui/button';
import { formatShortDate } from '../../../lib/format/dates';
import { reactivateCompany } from '../api/lifecycle-client';
import { readOnlyReasonOf, type EntitlementState } from '../entitlement-context';
import { LIFECYCLE_MESSAGES, lifecycleErrorText } from '../lifecycle-messages';
import type { CompanyHeader } from '../queries/use-company-name';

/**
 * Under the /c header while the company is deactivated (D-120), in the trial banner's place: who
 * deactivated it and when, and that changes are off for everyone. Managers get **Reactivate**
 * (refused with words while Pilotbin has suspended the company); employees are told to ask a
 * manager. From getEntitlement's reason, so it shows exactly when the server says so.
 */
export function DeactivatedBanner({
  companyId,
  role,
  entitlement,
  header,
  onReactivated,
}: {
  companyId: CompanyId;
  role: MemberRole;
  entitlement: EntitlementState;
  header: CompanyHeader;
  onReactivated: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  if (readOnlyReasonOf(entitlement) !== 'deactivated') return null;
  const name = header.name ?? 'This company';
  const deactivation = header.deactivation ?? null;
  const text =
    deactivation === null
      ? `${name} is deactivated. Changes are turned off for everyone.`
      : LIFECYCLE_MESSAGES.bannerBy(
          name,
          deactivation.byName,
          formatShortDate(deactivation.atMs, header.timeZone),
        );

  async function reactivate() {
    setBusy(true);
    setFailure(null);
    try {
      await reactivateCompany(companyId);
      onReactivated();
    } catch (error) {
      setFailure(lifecycleErrorText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="status" className="border-b border-border bg-warning-bg px-4 py-3 text-warning-fg">
      <div className="mx-auto flex max-w-3xl flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p>
          <strong className="font-semibold">{text}</strong>
          {role === 'manager' ? null : <> {LIFECYCLE_MESSAGES.bannerEmployee}</>}
          {failure === null ? null : <span className="block font-medium">{failure}</span>}
        </p>
        {role === 'manager' ? (
          <Button className="sm:w-auto" busy={busy} onClick={() => void reactivate()}>
            {LIFECYCLE_MESSAGES.reactivate}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
