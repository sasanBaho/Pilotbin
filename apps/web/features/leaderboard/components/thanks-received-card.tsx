'use client';

import type { CompanyId, ThanksDoc } from '@pilotbin/shared';
import { Gift, Trophy, X } from 'lucide-react';
import { useState } from 'react';

import { Icon } from '../../../components/ui/icons';
import { dismissThanks } from '../api/leaderboard-client';
import { LEADERBOARD_MESSAGES as M } from '../leaderboard-messages';

/**
 * The thank-you on the leader's Home (D-201): who sent it, the message as plain text, and the
 * reward when there is one, until they close it (on every device: the server remembers).
 */
export function ThanksReceivedCard({
  companyId,
  thanks,
}: {
  companyId: CompanyId;
  thanks: ThanksDoc;
}) {
  const [closed, setClosed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (closed) return null;

  async function close() {
    setBusy(true);
    setError(false);
    try {
      await dismissThanks(companyId);
      setClosed(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-labelledby="dashboard-thanks"
      className="flex flex-col gap-2 rounded-card border border-border bg-surface p-4 shadow-sm"
    >
      <div className="flex items-start gap-3">
        <span className="flex size-10 flex-none items-center justify-center rounded-full bg-attention-tint text-attention-tint-fg">
          <Icon icon={Trophy} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 id="dashboard-thanks" className="text-lg font-extrabold tracking-tight text-fg">
            {M.thanksTitle(thanks.fromName)}
          </h2>
          <p className="text-sm text-fg-muted">{M.thanksLead(thanks.month, thanks.points)}</p>
          <p className="break-words text-fg">{thanks.message}</p>
          {thanks.reward === null ? null : (
            <p className="inline-flex items-center gap-1.5 self-start rounded-full bg-attention-tint px-3 py-1 text-sm font-bold text-attention-tint-fg">
              <Icon icon={Gift} className="size-4" />
              {M.reward(thanks.reward)}
            </p>
          )}
          {error ? (
            <p role="alert" className="text-sm text-danger-fg">
              {M.closeFailed}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          aria-label={M.close}
          disabled={busy}
          onClick={() => {
            void close();
          }}
          className="inline-flex size-11 flex-none items-center justify-center rounded-full text-fg-muted hover:bg-surface-sunken disabled:opacity-50"
        >
          <Icon icon={X} />
        </button>
      </div>
    </section>
  );
}
