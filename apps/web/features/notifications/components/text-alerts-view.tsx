'use client';

import { isChosenForTexts } from '@pilotbin/shared';

import { useAuth } from '../../auth/auth-provider';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { SmsAlerts } from '../../settings/components/sms-alerts';

export const TEXT_ALERTS_MESSAGES = {
  title: 'Text alerts',
  lead: (company: string) =>
    `Low-stock texts for ${company}: a text to your phone when an item runs low or someone reports it low. At most one text per item a day. Only you see your number.`,
  thisCompany: 'this company',
  loading: 'Loading…',
} as const;
const M = TEXT_ALERTS_MESSAGES;

/**
 * Text alerts (D-202): a person's own low-stock texts, reached from the account menu and from the
 * Home card when the company chose them. A manager may always set them up (they also have
 * Settings → My notifications); an employee only while chosen. Either can turn them off or remove
 * the number at any time.
 */
export function TextAlertsView() {
  const { companyId, role } = useActiveCompany();
  const auth = useAuth();
  const uid = auth.status === 'signed_in' ? auth.user.uid : null;
  const header = useCompanyHeader(companyId);
  const loading = header.smsAlerts === undefined;
  const canAdd =
    role === 'manager' || (uid !== null && isChosenForTexts(header.smsAlerts ?? undefined, uid));
  return (
    <div className="flex max-w-2xl flex-col gap-5">
      <h1 className="text-3xl leading-tight font-extrabold tracking-tight text-fg sm:text-4xl">
        {M.title}
      </h1>
      <p className="text-fg-muted">{M.lead(header.name ?? M.thisCompany)}</p>
      <section className="flex flex-col gap-4 rounded-card border border-border bg-surface px-4.5 py-5 sm:px-6 sm:py-6">
        {loading ? (
          <p role="status" className="text-fg-muted">
            {M.loading}
          </p>
        ) : (
          <SmsAlerts
            companyId={companyId}
            canAdd={canAdd}
            showPlansLink={role === 'manager'}
            showUnavailable
          />
        )}
      </section>
    </div>
  );
}
