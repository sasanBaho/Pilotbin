'use client';

import {
  formatPhone,
  SMS_CONSENT_VERSION,
  smsConsentText,
  type CompanyId,
  type GetSmsStatusResult,
  type SmsStockAlertChoice,
} from '@pilotbin/shared';
import { useEffect, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { TextField } from '../../../components/ui/text-field';
import { callableErrorCode, rateLimitedMessage } from '../../../lib/errors/callable-error';
import { companyHref } from '../../../lib/routes/company-href';
import {
  confirmSmsVerification,
  getSmsStatus,
  removeSmsPhone,
  setSmsAlerts,
  startSmsVerification,
} from '../api/notifications-client';

export const SMS_MESSAGES = {
  legend: 'Low-stock texts',
  intro: 'A text to your phone with a link to the item, never its name. Premium only.',
  notOnPlan: 'Low-stock texts come with the Premium plan.',
  seePlans: 'See plans',
  phoneLabel: 'Mobile number (Canada)',
  phoneHint: 'For example 416 555 0123.',
  sendCode: 'Text me a code',
  codeSentTo: (phone: string) => `We texted a 6-digit code to ${formatPhone(phone)}.`,
  codeLabel: 'Code',
  agree: 'Agree and turn on texts',
  otherNumber: 'Use a different number',
  goesTo: (phone: string) => `Texts go to ${formatPhone(phone)}.`,
  on: 'On',
  off: 'Off',
  remove: 'Remove this number',
  optedOut:
    'You replied STOP to our texts, so they’re off. To turn them back on, reply START to the Pilotbin number.',
  saved: (choice: SmsStockAlertChoice) =>
    choice === 'off' ? 'Low-stock texts are off.' : 'Low-stock texts are on.',
  removed: 'Your number is removed.',
  phoneInvalid: 'Enter a Canadian mobile number, like 416 555 0123.',
  codeInvalid: 'That code didn’t work. Check it, or ask for a new one.',
  sendFailed: 'We couldn’t text that number. Check it and try again.',
  unavailable: 'Texts aren’t available right now.',
  loadFailed: "We couldn't load your texts. Check your connection and try again.",
  failed: "We couldn't save that. Check your connection and try again.",
} as const;
const M = SMS_MESSAGES;

/** A refused call, in words; never the code. */
export function smsErrorText(error: unknown): string {
  switch (callableErrorCode(error)) {
    case 'INVALID_INPUT':
      return M.phoneInvalid;
    case 'SMS_CODE_INVALID':
      return M.codeInvalid;
    case 'SMS_SEND_FAILED':
      return M.sendFailed;
    case 'SMS_OPTED_OUT':
      return M.optedOut;
    case 'SMS_NOT_ON_PLAN':
      return M.notOnPlan;
    case 'SMS_UNAVAILABLE':
      return M.unavailable;
    case 'RATE_LIMITED':
      return rateLimitedMessage(error);
    default:
      return M.failed;
  }
}

type Load =
  { state: 'loading' } | { state: 'error' } | { state: 'ready'; value: GetSmsStatusResult };

/**
 * Settings → My notifications → texts (D-180 §12, slice S1), a manager's own. Shows nothing while
 * texts are switched off. Adding a number: a code, then the consent in its exact words, which the
 * server records with its version. Then On/Off for this company, or remove the number.
 */
export function SmsAlerts({ companyId }: { companyId: CompanyId }) {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    let live = true;
    getSmsStatus(companyId).then(
      (value) => {
        if (live) setLoad({ state: 'ready', value });
      },
      () => {
        if (live) setLoad({ state: 'error' });
      },
    );
    return () => {
      live = false;
    };
  }, [companyId]);

  if (load.state === 'loading') return null;
  if (load.state === 'error') return <FormAlert tone="error">{M.loadFailed}</FormAlert>;
  const status = load.value;
  if (!status.available) return null;

  async function act(run: () => Promise<Partial<GetSmsStatusResult>>, success?: string) {
    setBusy(true);
    setNotice(null);
    try {
      const change = await run();
      setLoad((current) =>
        current.state === 'ready'
          ? { state: 'ready', value: { ...current.value, ...change } }
          : current,
      );
      if (success !== undefined) setNotice({ tone: 'success', text: success });
    } catch (error) {
      setNotice({ tone: 'error', text: smsErrorText(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className="flex flex-col gap-3" disabled={busy}>
      <legend className="mb-1 font-bold text-fg">{M.legend}</legend>
      <p className="text-sm text-fg-muted">{M.intro}</p>
      {!status.onPlan ? (
        <p className="text-fg">
          {M.notOnPlan}{' '}
          <a
            className="font-semibold underline underline-offset-2"
            href={companyHref(companyId, 'billing')}
          >
            {M.seePlans}
          </a>
        </p>
      ) : status.phone !== null ? (
        <PhoneOnFile
          status={status}
          onChoose={(choice) =>
            act(async () => {
              const result = await setSmsAlerts(companyId, choice);
              return { stockAlerts: result.smsStockAlerts ?? choice };
            }, M.saved(choice))
          }
          onRemove={() =>
            act(async () => {
              await removeSmsPhone(companyId);
              return { phone: null, stockAlerts: 'off', optedOut: false };
            }, M.removed)
          }
        />
      ) : (
        <AddPhone
          pendingPhone={status.pendingPhone}
          onSend={(phone) =>
            act(async () => {
              const result = await startSmsVerification(companyId, phone);
              return { pendingPhone: result.phone };
            })
          }
          onConfirm={(code) =>
            act(async () => {
              const result = await confirmSmsVerification(companyId, code);
              return { phone: result.phone, pendingPhone: null, stockAlerts: 'on' };
            }, M.saved('on'))
          }
          onRestart={() => act(() => Promise.resolve({ pendingPhone: null }))}
        />
      )}
      <div aria-live="polite">
        {notice === null ? null : <FormAlert tone={notice.tone}>{notice.text}</FormAlert>}
      </div>
    </fieldset>
  );
}

function PhoneOnFile({
  status,
  onChoose,
  onRemove,
}: {
  status: GetSmsStatusResult;
  onChoose: (choice: SmsStockAlertChoice) => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  return (
    <>
      {status.optedOut ? (
        <FormAlert tone="info">{M.optedOut}</FormAlert>
      ) : (
        <div className="flex flex-col gap-2" role="radiogroup" aria-label={M.legend}>
          {(['on', 'off'] as const).map((choice) => (
            <label
              key={choice}
              className="flex min-h-12 items-center gap-3 rounded-control border border-control-border px-4 py-2"
            >
              <input
                type="radio"
                name="sms-alerts"
                className="size-5 flex-none"
                checked={status.stockAlerts === choice}
                onChange={() => {
                  void onChoose(choice);
                }}
              />
              <span className="text-fg">{choice === 'on' ? M.on : M.off}</span>
            </label>
          ))}
        </div>
      )}
      <p className="text-sm text-fg-muted">
        {status.phone === null ? null : M.goesTo(status.phone)}
      </p>
      <Button variant="secondary" className="sm:self-start" onClick={() => void onRemove()}>
        {M.remove}
      </Button>
    </>
  );
}

function AddPhone({
  pendingPhone,
  onSend,
  onConfirm,
  onRestart,
}: {
  pendingPhone: string | null;
  onSend: (phone: string) => Promise<void>;
  onConfirm: (code: string) => Promise<void>;
  onRestart: () => Promise<void>;
}) {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  if (pendingPhone === null) {
    return (
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void onSend(phone);
        }}
      >
        <TextField
          label={M.phoneLabel}
          hint={M.phoneHint}
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          value={phone}
          onChange={(event) => {
            setPhone(event.target.value);
          }}
        />
        <Button type="submit" className="sm:self-start">
          {M.sendCode}
        </Button>
      </form>
    );
  }
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void onConfirm(code);
      }}
    >
      <p className="text-fg">{M.codeSentTo(pendingPhone)}</p>
      <TextField
        label={M.codeLabel}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        value={code}
        onChange={(event) => {
          setCode(event.target.value.replace(/[^0-9]/g, ''));
        }}
      />
      <p className="rounded-control border border-border bg-surface-sunken px-4 py-3 text-sm text-fg">
        {smsConsentText(SMS_CONSENT_VERSION, pendingPhone)}
      </p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="submit" disabled={code.length !== 6}>
          {M.agree}
        </Button>
        <Button variant="link" onClick={() => void onRestart()}>
          {M.otherNumber}
        </Button>
      </div>
    </form>
  );
}
