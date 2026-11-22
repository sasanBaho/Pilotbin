'use client';

import type { CompanyId, StockAlertChoice } from '@pilotbin/shared';
import { useState } from 'react';

import { FormAlert } from '../../../components/ui/form-alert';
import { useAuth } from '../../auth/auth-provider';
import { updateNotificationSettings } from '../api/notifications-client';
import { useMyNotifications } from '../queries/use-my-notifications';
import { CompanySmsAlerts } from './company-sms-alerts';
import { SmsAlerts } from './sms-alerts';

export const MY_NOTIFICATIONS_MESSAGES = {
  title: 'My notifications',
  description:
    'Emails to you when an item in this company runs low or someone reports it low. At most one email per item every 12 hours. Only you see this choice.',
  legend: 'Low-stock emails',
  immediate: 'Immediately',
  off: 'Off',
  goesTo: (email: string) => `Emails go to ${email}, the address you sign in with.`,
  noEmail: 'Your sign-in email isn’t verified, so no emails can be sent to you.',
  bounced: 'Emails to your address are bouncing. Check the address you sign in with.',
  complained: 'You marked one of these emails as spam, so they’re off. You can turn them back on.',
  saved: (choice: StockAlertChoice) =>
    choice === 'off' ? 'Low-stock emails are off.' : 'Low-stock emails are on.',
  loadFailed: "We couldn't load your notifications. Check your connection and try again.",
  saveFailed: "We couldn't save that. Check your connection and try again.",
} as const;

/**
 * Settings → My notifications (D-180 §4), the manager's own: on or off, saved at once. Works in a
 * read-only company too (it's the person's choice, not company data).
 */
export function MyNotificationsSection({ companyId }: { companyId: CompanyId }) {
  const auth = useAuth();
  const uid = auth.status === 'signed_in' ? auth.user.uid : null;
  const mine = useMyNotifications(uid, companyId);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const M = MY_NOTIFICATIONS_MESSAGES;

  async function choose(choice: StockAlertChoice) {
    setBusy(true);
    setNotice(null);
    try {
      const result = await updateNotificationSettings(companyId, choice);
      setNotice({ tone: 'success', text: M.saved(result.stockAlerts) });
    } catch {
      setNotice({ tone: 'error', text: M.saveFailed });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      id="settings-notifications"
      aria-labelledby="notifications-heading"
      className="flex scroll-mt-6 flex-col gap-4 rounded-card border border-border bg-surface px-4.5 py-5 sm:px-6 sm:py-6"
    >
      <div className="flex flex-col gap-1">
        <h2 id="notifications-heading" className="text-xl font-extrabold text-fg">
          {M.title}
        </h2>
        <p className="text-fg-muted">{M.description}</p>
      </div>
      {mine.state === 'loading' ? (
        <p role="status" className="text-fg-muted">
          Loading…
        </p>
      ) : mine.state === 'error' ? (
        <FormAlert tone="error">{M.loadFailed}</FormAlert>
      ) : (
        <>
          <fieldset className="flex flex-col gap-2" disabled={busy}>
            <legend className="mb-2 font-bold text-fg">{M.legend}</legend>
            {(['immediate', 'off'] as const).map((choice) => (
              <label
                key={choice}
                className="flex min-h-12 items-center gap-3 rounded-control border border-control-border px-4 py-2"
              >
                <input
                  type="radio"
                  name="stock-alerts"
                  className="size-5 flex-none"
                  checked={mine.stockAlerts === choice}
                  onChange={() => {
                    void choose(choice);
                  }}
                />
                <span className="text-fg">{choice === 'off' ? M.off : M.immediate}</span>
              </label>
            ))}
          </fieldset>
          <p className="text-sm text-fg-muted">
            {mine.email === null ? M.noEmail : M.goesTo(mine.email)}
          </p>
          {mine.emailStatus === 'bounced' ? (
            <FormAlert tone="warning">{M.bounced}</FormAlert>
          ) : null}
          {mine.emailStatus === 'complained' ? (
            <FormAlert tone="info">{M.complained}</FormAlert>
          ) : null}
          <SmsAlerts companyId={companyId} />
          {/* D-202: the company's texts, under the manager's own (owner, 2026-11-22). */}
          <CompanySmsAlerts companyId={companyId} />
        </>
      )}
      <div aria-live="polite">
        {notice === null ? null : <FormAlert tone={notice.tone}>{notice.text}</FormAlert>}
      </div>
    </section>
  );
}
