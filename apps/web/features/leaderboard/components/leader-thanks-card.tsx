'use client';

import {
  THANKS_REWARD_SUGGESTIONS,
  thanksMessageSchema,
  thanksRewardSchema,
  type BoardEntry,
  type CompanyId,
} from '@pilotbin/shared';
import { Trophy } from 'lucide-react';
import { useState } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { TextArea } from '../../../components/ui/text-area';
import { TextField } from '../../../components/ui/text-field';
import { newRequestId } from '../../../lib/ids';
import { sendThanks } from '../api/leaderboard-client';
import { LEADERBOARD_MESSAGES as M, sendThanksErrorText } from '../leaderboard-messages';

const HIDE_KEY = (companyId: CompanyId) => `pilotbin.leaderThanksHidden.${companyId}`;

/** "Not now" is remembered on this device for that month only (storage may be unavailable). */
function hiddenMonth(companyId: CompanyId): string | null {
  try {
    return window.localStorage.getItem(HIDE_KEY(companyId));
  } catch {
    return null;
  }
}

function hideMonth(companyId: CompanyId, month: string): void {
  try {
    window.localStorage.setItem(HIDE_KEY(companyId), month);
  } catch {
    // Hidden for this visit only.
  }
}

/**
 * The manager's card from the 1st (D-201): last month's leader, until a manager thanks them (for
 * every manager) or this manager taps Not now (on this device, for that month). Send thanks opens
 * a short message and an optional reward; the server checks the leader again. After sending,
 * the card stays with "Thanks sent" until the next load (which no longer shows it).
 */
export function LeaderThanksCard({
  companyId,
  month,
  leader,
}: {
  companyId: CompanyId;
  /** The month they led ("2026-10"). */
  month: string;
  leader: BoardEntry;
}) {
  const [hidden, setHidden] = useState(() => hiddenMonth(companyId) === month);
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  if (hidden) return null;

  return (
    <section
      aria-labelledby="dashboard-leader"
      className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4 shadow-sm"
    >
      <div className="flex items-start gap-3">
        <span className="flex size-10 flex-none items-center justify-center rounded-full bg-attention-tint text-attention-tint-fg">
          <Icon icon={Trophy} />
        </span>
        <div className="flex min-w-0 flex-col">
          <h2 id="dashboard-leader" className="text-lg font-extrabold tracking-tight text-fg">
            {M.leaderTitle(month)}
          </h2>
          <p className="text-fg">{M.leaderLine(leader.name, leader.points)}</p>
        </div>
      </div>
      {done !== null ? (
        <p role="status" className="text-fg">
          {done}
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="attention"
            className="sm:w-auto"
            onClick={() => {
              setOpen(true);
            }}
          >
            {M.sendThanks}
          </Button>
          <Button
            variant="secondary"
            className="sm:w-auto"
            onClick={() => {
              hideMonth(companyId, month);
              setHidden(true);
            }}
          >
            {M.notNow}
          </Button>
        </div>
      )}
      <ThanksDialog
        open={open}
        companyId={companyId}
        month={month}
        leader={leader}
        onClose={() => {
          setOpen(false);
        }}
        onSent={(text) => {
          setOpen(false);
          setDone(text);
        }}
      />
    </section>
  );
}

function ThanksDialog({
  open,
  companyId,
  month,
  leader,
  onClose,
  onSent,
}: {
  open: boolean;
  companyId: CompanyId;
  month: string;
  leader: BoardEntry;
  onClose: () => void;
  onSent: (text: string) => void;
}) {
  const [message, setMessage] = useState(() => M.defaultMessage(month));
  const [reward, setReward] = useState('');
  const [requestId] = useState(() => newRequestId());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const messageCheck = thanksMessageSchema.safeParse(message);
  const rewardCheck = reward.trim() === '' ? null : thanksRewardSchema.safeParse(reward);
  const messageError = messageCheck.success ? undefined : messageCheck.error.issues[0]?.message;
  const rewardError =
    rewardCheck === null || rewardCheck.success ? undefined : rewardCheck.error.issues[0]?.message;

  async function submit() {
    if (!messageCheck.success || rewardError !== undefined) return;
    setBusy(true);
    setError(null);
    try {
      const result = await sendThanks(
        companyId,
        requestId,
        leader.uid,
        messageCheck.data,
        rewardCheck?.success === true ? rewardCheck.data : null,
      );
      onSent(result.sent ? M.sent(leader.name) : M.alreadySent);
    } catch (caught) {
      setError(sendThanksErrorText(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} title={M.dialogTitle(leader.name)} onCancel={onClose} placement="sheet">
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <TextArea
          label={M.messageLabel}
          value={message}
          maxLength={300}
          error={messageError}
          onChange={(event) => {
            setMessage(event.target.value);
          }}
        />
        <TextField
          label={M.rewardLabel}
          value={reward}
          maxLength={60}
          hint={M.rewardHint}
          error={rewardError}
          onChange={(event) => {
            setReward(event.target.value);
          }}
        />
        <div className="flex flex-wrap gap-2" role="group" aria-label="Reward suggestions">
          {THANKS_REWARD_SUGGESTIONS.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              aria-pressed={reward === suggestion}
              onClick={() => {
                setReward(suggestion);
              }}
              className="inline-flex min-h-11 items-center rounded-full border border-border-strong px-4 text-sm font-bold text-fg hover:bg-surface-sunken aria-pressed:bg-tint"
            >
              {suggestion}
            </button>
          ))}
        </div>
        {error === null ? null : <FormAlert tone="error">{error}</FormAlert>}
        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <Button type="submit" variant="attention" busy={busy} className="sm:w-auto">
            {busy ? M.sending : M.send}
          </Button>
          <Button variant="secondary" onClick={onClose} disabled={busy} className="sm:w-auto">
            {M.cancel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
