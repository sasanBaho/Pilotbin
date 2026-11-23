'use client';

import {
  SMS_RECIPIENTS_MAX,
  type CompanyId,
  type GetSmsAlertSettingsResult,
  type SmsAlertMode,
  type SmsTeamMember,
} from '@pilotbin/shared';
import { useEffect, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { Switch } from '../../../components/ui/switch';
import { callableErrorCode } from '../../../lib/errors/callable-error';
import { companyHref } from '../../../lib/routes/company-href';
import { getSmsAlertSettings, updateSmsAlertSettings } from '../api/notifications-client';
import { SmsAlerts } from './sms-alerts';

export const COMPANY_SMS_MESSAGES = {
  legend: 'Low-stock texts',
  intro:
    'A text when an item runs low or someone reports it low, with the item’s name and what’s left. At most one text per item for each person a day.',
  formLabel: 'Who gets low-stock texts',
  notOnPlan: 'Low-stock texts come with the Ultra and Premium plans.',
  seePlans: 'See plans',
  whoLegend: 'Who gets them',
  managers: 'All managers',
  managersHint: 'Each manager who adds their mobile number.',
  chosen: 'Chosen people',
  chosenHint: `Up to ${String(SMS_RECIPIENTS_MAX)} people from your team, managers or employees. Each adds their own number from their Home.`,
  pickLegend: `Choose up to ${String(SMS_RECIPIENTS_MAX)} people`,
  yourNumber: 'Your mobile number',
  status: {
    on: 'Getting texts',
    no_phone: 'Hasn’t set up texts yet',
    off: 'Turned texts off',
  },
  role: { manager: 'Manager', employee: 'Employee' },
  nobody: 'Nobody is getting texts yet.',
  pickSomeone: 'Choose one or two people.',
  save: 'Save',
  saved: (enabled: boolean) =>
    enabled
      ? 'Low-stock texts are on for the company.'
      : 'Low-stock texts are off for the company.',
  readOnly: 'While the company is read-only, texts can be turned off but not on.',
  notFound: 'Someone you chose is no longer on the team. Choose again.',
  unavailable: 'Texts aren’t available right now.',
  loadFailed: "We couldn't load the low-stock texts. Check your connection and try again.",
  saveFailed: "We couldn't save that. Check your connection and try again.",
} as const;
const M = COMPANY_SMS_MESSAGES;

export function companySmsErrorText(error: unknown): string {
  switch (callableErrorCode(error)) {
    case 'ENTITLEMENT_READ_ONLY':
    case 'ENTITLEMENT_BLOCKED':
      return M.readOnly;
    case 'MEMBER_NOT_FOUND':
      return M.notFound;
    case 'SMS_NOT_ON_PLAN':
      return M.notOnPlan;
    case 'SMS_UNAVAILABLE':
      return M.unavailable;
    default:
      return M.saveFailed;
  }
}

interface Draft {
  enabled: boolean;
  mode: SmsAlertMode;
  recipients: string[];
}

/** Who the draft texts: the managers, or the chosen people. */
export function textedPeople(draft: Draft, team: readonly SmsTeamMember[]): SmsTeamMember[] {
  return draft.mode === 'managers'
    ? team.filter((m) => m.role === 'manager')
    : team.filter((m) => draft.recipients.includes(m.uid));
}

const radioRow =
  'flex min-h-12 items-center gap-3 rounded-control border border-control-border px-4 py-2';

/**
 * Settings → My notifications → Low-stock texts (D-202; owner, 2026-11-22), managers. First the
 * company's switch; Off is saved at once (like the email choice), On shows the rest: the manager's
 * own mobile number, then who gets them (All managers, or one or two chosen people, each with a
 * status, never a number) saved with Save. Nothing while texts are switched off for Pilotbin;
 * on a plan without texts (and texts off here), the plan sentence.
 */
export function LowStockTexts({ companyId }: { companyId: CompanyId }) {
  const [load, setLoad] = useState<GetSmsAlertSettingsResult | 'loading' | 'error'>('loading');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    let live = true;
    getSmsAlertSettings(companyId).then(
      (value) => {
        if (!live) return;
        setLoad(value);
        setDraft({ enabled: value.enabled, mode: value.mode, recipients: value.recipients });
      },
      () => {
        if (live) setLoad('error');
      },
    );
    return () => {
      live = false;
    };
  }, [companyId]);

  if (load === 'loading') return null;
  if (load === 'error' || draft === null) return <FormAlert tone="error">{M.loadFailed}</FormAlert>;
  if (!load.available) return null;

  async function save(next: Draft) {
    setBusy(true);
    setNotice(null);
    try {
      await updateSmsAlertSettings(companyId, next);
      setLoad(await getSmsAlertSettings(companyId));
      setNotice({ tone: 'success', text: M.saved(next.enabled) });
    } catch (error) {
      setNotice({ tone: 'error', text: companySmsErrorText(error) });
    } finally {
      setBusy(false);
    }
  }

  function choose(enabled: boolean) {
    if (draft === null || load === 'loading' || load === 'error') return;
    const next = { ...draft, enabled };
    setDraft(next);
    setNotice(null);
    // Off is saved at once when texts are on; On waits for who gets them and Save.
    if (!enabled && load.enabled) void save(next);
  }

  const needsSomeone = draft.enabled && draft.mode === 'chosen' && draft.recipients.length === 0;
  const noticeArea = (
    <div aria-live="polite">
      {notice === null ? null : <FormAlert tone={notice.tone}>{notice.text}</FormAlert>}
    </div>
  );
  return (
    <div className="flex flex-col gap-4">
      {!load.onPlan && !load.enabled ? (
        <div className="flex flex-col gap-1">
          <p className="font-bold text-fg">{M.legend}</p>
          <p className="text-sm text-fg-muted">{M.intro}</p>
          <p className="text-fg">
            {M.notOnPlan}{' '}
            <a
              className="font-semibold underline underline-offset-2"
              href={companyHref(companyId, 'billing')}
            >
              {M.seePlans}
            </a>
          </p>
        </div>
      ) : (
        <Switch
          label={M.legend}
          description={M.intro}
          checked={draft.enabled}
          disabled={busy}
          placement="end"
          onChange={choose}
        />
      )}
      {draft.enabled ? (
        <>
          <SmsAlerts companyId={companyId} legend={M.yourNumber} showIntro={false} />
          <form
            aria-label={M.formLabel}
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!needsSomeone) void save(draft);
            }}
          >
            <WhoGetsThem draft={draft} team={load.team} disabled={busy} onChange={setDraft} />
            {needsSomeone ? <p className="text-sm text-danger-fg">{M.pickSomeone}</p> : null}
            <Button type="submit" busy={busy} disabled={needsSomeone} className="sm:self-start">
              {M.save}
            </Button>
            {noticeArea}
          </form>
        </>
      ) : (
        noticeArea
      )}
    </div>
  );
}

function WhoGetsThem({
  draft,
  team,
  disabled,
  onChange,
}: {
  draft: Draft;
  team: readonly SmsTeamMember[];
  disabled: boolean;
  onChange: (draft: Draft) => void;
}) {
  const texted = textedPeople(draft, team);
  const full = draft.recipients.length >= SMS_RECIPIENTS_MAX;
  return (
    <>
      <fieldset className="flex flex-col gap-2" disabled={disabled}>
        <legend className="mb-2 font-bold text-fg">{M.whoLegend}</legend>
        {(['managers', 'chosen'] as const).map((mode) => (
          <label key={mode} className={radioRow}>
            <input
              type="radio"
              name="company-texts-mode"
              className="size-5 flex-none"
              checked={draft.mode === mode}
              onChange={() => {
                onChange({ ...draft, mode });
              }}
            />
            <span className="flex flex-col">
              <span className="text-fg">{mode === 'managers' ? M.managers : M.chosen}</span>
              <span className="text-sm text-fg-muted">
                {mode === 'managers' ? M.managersHint : M.chosenHint}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      {draft.mode === 'chosen' ? (
        <fieldset className="flex flex-col gap-2" disabled={disabled}>
          <legend className="mb-2 font-bold text-fg">{M.pickLegend}</legend>
          {team.map((person) => {
            const checked = draft.recipients.includes(person.uid);
            return (
              <label key={person.uid} className={radioRow}>
                <input
                  type="checkbox"
                  className="size-5 flex-none"
                  checked={checked}
                  disabled={!checked && full}
                  onChange={() => {
                    onChange({
                      ...draft,
                      recipients: checked
                        ? draft.recipients.filter((uid) => uid !== person.uid)
                        : [...draft.recipients, person.uid],
                    });
                  }}
                />
                <PersonText person={person} />
              </label>
            );
          })}
        </fieldset>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={M.managers}>
          {texted.map((person) => (
            <li key={person.uid} className="flex min-h-12 items-center px-4 py-2">
              <PersonText person={person} />
            </li>
          ))}
        </ul>
      )}
      {texted.length > 0 && texted.every((m) => m.status !== 'on') ? (
        <FormAlert tone="warning">{M.nobody}</FormAlert>
      ) : null}
    </>
  );
}

function PersonText({ person }: { person: SmsTeamMember }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className="truncate font-semibold text-fg">{person.name}</span>
      <span className="text-sm text-fg-muted">
        {`${M.role[person.role]} · ${M.status[person.status]}`}
      </span>
    </span>
  );
}
