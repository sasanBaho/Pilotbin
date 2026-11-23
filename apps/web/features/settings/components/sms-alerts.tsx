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

import { PrivacyLink, TermsLink } from '../../../components/legal-links';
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
  intro:
    'A text to your phone when an item runs low or someone reports it low, with the item’s name and what’s left. At most one text per item a day.',
  notOnPlan: 'Low-stock texts come with the Ultra and Premium plans.',
  notChosen:
    'Your company hasn’t chosen you to get low-stock texts. A manager can choose you in Settings.',
  seePlans: 'See plans',
  phoneLabel: 'Mobile number',
  phoneHint: 'A Canadian mobile number, like 416 555 0123.',
  sendCode: 'Text me a code',
  codeSentTo: (phone: string) => `We texted a 6-digit code to ${formatPhone(phone)}.`,
  codeLabel: 'Code',
  agree: 'Agree and turn on texts',
  consentCheck: 'I agree to get these texts.',
  otherNumber: 'Use a different number',
  goesTo: (phone: string) => `Texts go to ${formatPhone(phone)}.`,
  ownChoice: 'Texts to your number',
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
    case 'SMS_NOT_CHOSEN':
      return M.notChosen;
    case 'RATE_LIMITED':
      return rateLimitedMessage(error);
    default:
      return M.failed;
  }
}

type Load =
  { state: 'loading' } | { state: 'error' } | { state: 'ready'; value: GetSmsStatusResult };

/**
 * A person's own texts (D-180 §12, slice S1; D-202): Settings → My notifications for a manager,
 * Text alerts for a chosen employee. Shows nothing while texts are switched off. Adding a number:
 * a code, then the consent in its exact words, which the server records with its version. Then
 * On/Off for this company, or remove the number. `canAdd` false (an employee not chosen): no new
 * number, but a number on file can still be turned off or removed.
 */
export function SmsAlerts({
  companyId,
  canAdd = true,
  showPlansLink = true,
  showUnavailable = false,
  legend = M.legend,
  showIntro = true,
}: {
  companyId: CompanyId;
  /** The part's title: "Low-stock texts", or "Your mobile number" under the company's choice. */
  legend?: string;
  showIntro?: boolean;
  canAdd?: boolean;
  /** Say so when texts are switched off for Pilotbin (the Text alerts page), not just hide. */
  showUnavailable?: boolean;
  /** The Billing page is managers': employees get the sentence without the link. */
  showPlansLink?: boolean;
}) {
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
  if (!status.available) {
    return showUnavailable ? <p className="text-fg">{M.unavailable}</p> : null;
  }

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
      <legend className="mb-1 font-bold text-fg">{legend}</legend>
      {showIntro ? <p className="text-sm text-fg-muted">{M.intro}</p> : null}
      {!status.onPlan ? (
        <p className="text-fg">
          {M.notOnPlan}
          {showPlansLink ? (
            <>
              {' '}
              <a
                className="font-semibold underline underline-offset-2"
                href={companyHref(companyId, 'billing')}
              >
                {M.seePlans}
              </a>
            </>
          ) : null}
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
      ) : !canAdd ? (
        <p className="text-fg">{M.notChosen}</p>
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
        <div className="flex flex-col gap-2" role="radiogroup" aria-label={M.ownChoice}>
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
  // D-202: consent is a checkbox the person ticks themselves, never pre-ticked.
  const [agreed, setAgreed] = useState(false);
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
      <div className="flex flex-col gap-3 rounded-control border border-border bg-surface-sunken px-4 py-3 text-sm text-fg">
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            className="mt-0.5 size-5 flex-none"
            checked={agreed}
            onChange={(event) => {
              setAgreed(event.target.checked);
            }}
          />
          <span>{smsConsentText(SMS_CONSENT_VERSION, pendingPhone)}</span>
        </label>
        <p className="flex flex-wrap gap-x-4">
          <TermsLink>Terms of Service</TermsLink>
          <PrivacyLink />
        </p>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="submit" disabled={code.length !== 6 || !agreed}>
          {M.agree}
        </Button>
        <Button variant="link" onClick={() => void onRestart()}>
          {M.otherNumber}
        </Button>
      </div>
    </form>
  );
}
