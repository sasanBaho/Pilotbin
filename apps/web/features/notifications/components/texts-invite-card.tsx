'use client';

import { isChosenForTexts, type CompanyId, type CompanySmsAlerts } from '@pilotbin/shared';
import { MessageSquareText } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { companyHref } from '../../../lib/routes/company-href';
import { setSmsAlerts } from '../../settings/api/notifications-client';
import { ownTextChoice } from '../queries/own-text-choice';

export const TEXTS_INVITE_MESSAGES = {
  title: 'Get low-stock texts?',
  body: (company: string) =>
    `A manager chose you to get a text when an item at ${company} runs low. Add your mobile number to start.`,
  thisCompany: 'this company',
  add: 'Add my number',
  noThanks: 'No thanks',
  failed: "We couldn't save that. Check your connection and try again.",
} as const;
const M = TEXTS_INVITE_MESSAGES;

/**
 * On Home for someone the company chose for its low-stock texts (D-202), until they decide: Add
 * my number (the Text alerts page) or No thanks (texts off for this company, remembered on every
 * device). Reads the person's own choice only while they are chosen.
 */
export function TextsInviteCard({
  companyId,
  uid,
  companyName,
  smsAlerts,
}: {
  companyId: CompanyId;
  uid: string | null;
  companyName: string | null;
  smsAlerts: CompanySmsAlerts | null | undefined;
}) {
  const chosen = uid !== null && isChosenForTexts(smsAlerts ?? undefined, uid);
  const [undecided, setUndecided] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!chosen) {
      setUndecided(false);
      return undefined;
    }
    let live = true;
    ownTextChoice(uid, companyId).then(
      (choice) => {
        if (live) setUndecided(choice === null);
      },
      () => {
        // Unreadable: ask nothing rather than ask wrongly.
        if (live) setUndecided(false);
      },
    );
    return () => {
      live = false;
    };
  }, [chosen, uid, companyId]);

  if (!chosen || !undecided) return null;

  async function noThanks() {
    setBusy(true);
    setFailed(false);
    try {
      await setSmsAlerts(companyId, 'off');
      setUndecided(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-labelledby="dashboard-texts"
      className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4 shadow-sm"
    >
      <div className="flex items-start gap-3">
        <span className="flex size-10 flex-none items-center justify-center rounded-full bg-tint text-tint-fg">
          <Icon icon={MessageSquareText} />
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="dashboard-texts" className="text-lg font-extrabold tracking-tight text-fg">
            {M.title}
          </h2>
          <p className="text-fg">{M.body(companyName ?? M.thisCompany)}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Link
          href={companyHref(companyId, 'textAlerts')}
          className="inline-flex min-h-11 items-center rounded-full bg-attention px-5 font-bold text-on-attention hover:bg-attention-hover"
        >
          {M.add}
        </Link>
        <Button
          variant="secondary"
          busy={busy}
          className="sm:w-auto"
          onClick={() => void noThanks()}
        >
          {M.noThanks}
        </Button>
      </div>
      {failed ? <FormAlert tone="error">{M.failed}</FormAlert> : null}
    </section>
  );
}
