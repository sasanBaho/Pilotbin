'use client';

import {
  CURRENCIES,
  currencyLabel,
  currencySchema,
  type CompanyId,
  type Currency,
} from '@pilotbin/shared';
import { useEffect, useMemo, useRef, useState, type FocusEvent, type ReactNode } from 'react';

import { FormAlert } from '../../../components/ui/form-alert';
import { SelectField } from '../../../components/ui/select-field';
import { Switch } from '../../../components/ui/switch';
import { TextField } from '../../../components/ui/text-field';
import { useActiveCompany } from '../../company/company-context';
import {
  readOnlyReasonOf,
  useCompanyEntitlement,
  writesAllowed,
} from '../../company/entitlement-context';
import {
  readCompanyFromServer,
  updateCompany,
  updateCompanySettings,
} from '../api/settings-client';
import { useCompanySettings } from '../queries/use-company-settings';
import { SETTINGS_MESSAGES } from '../settings-errors';
import {
  FOLLOW_UP_RANGE,
  followUpDraft,
  parseFollowUp,
  parseProfile,
  profileDraft,
  type FollowUpDraft,
  type FollowUpField,
  type ProfileField,
} from '../settings-forms';
import {
  currencyChanges,
  followUpChanges,
  profileChanges,
  sectionValues,
  stockChanges,
  type ProfileValues,
  type SectionKey,
  type SectionValues,
  type Versioned,
} from '../settings-model';
import { timeZoneLabel, timeZoneOptions } from '../time-zones';
import { EmployeesSection } from './employees-section';
import { LifecycleSection } from './lifecycle-section';
import { SectionFrame, useSection } from './section';
import { PageHeader } from '../../../components/ui/page-header';
import { useReadOnlyText } from '../../company/entitlement-context';

/**
 * /c/settings/ (D-068 §5), managers only. Sections, each its own form and Save: the company
 * profile (updateCompany), the currency under it (D-136), stock, follow-up timing and what
 * employees can do (D-135; all updateCompanySettings). Every
 * save carries the version the section started from; see useSection and saveWithRebase. In a
 * read-only company the fields are disabled and Save is gone. Last, Deactivate (or, while
 * deactivated, Reactivate; D-120). The callables decide everything;
 * an employee who reaches this page gets a notice and no form.
 */
export function SettingsView() {
  const { companyId, role } = useActiveCompany();
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <PageHeader section="settings" title="Settings" />
      {role === 'manager' ? (
        <Settings companyId={companyId} />
      ) : (
        <FormAlert tone="info">{SETTINGS_MESSAGES.managersOnly}</FormAlert>
      )}
    </main>
  );
}

function Settings({ companyId }: { companyId: CompanyId }) {
  const readOnly = useReadOnlyText();
  const company = useCompanySettings(companyId);
  const { entitlement, refresh } = useCompanyEntitlement();
  const canWrite = writesAllowed(entitlement);

  if (company.state === 'loading') {
    return (
      <p role="status" className="text-fg-muted">
        Loading settings…
      </p>
    );
  }
  if (company.state === 'error') {
    return <FormAlert tone="error">{SETTINGS_MESSAGES.loadFailed}</FormAlert>;
  }

  const { version, values } = company.company;
  const live = <K extends SectionKey>(key: K): Versioned<SectionValues[K]> => ({
    version,
    values: values[key],
  });
  const readServer =
    <K extends SectionKey>(key: K) =>
    async (): Promise<Versioned<SectionValues[K]>> => {
      const current = await readCompanyFromServer(companyId);
      return { version: current.version, values: sectionValues(current)[key] };
    };
  const common = { companyId, canWrite, onEntitlementChange: refresh };

  return (
    <>
      {!canWrite ? <FormAlert tone="warning">{readOnly('settings')}</FormAlert> : null}
      <ProfileSection {...common} live={live('profile')} readServer={readServer('profile')} />
      <CurrencySection {...common} live={live('currency')} readServer={readServer('currency')} />
      <StockSection {...common} live={live('stock')} readServer={readServer('stock')} />
      <FollowUpSection {...common} live={live('followUp')} readServer={readServer('followUp')} />
      <EmployeesSection {...common} live={live('employees')} readServer={readServer('employees')} />
      <LifecycleSection
        companyId={companyId}
        name={values.profile.name}
        deactivated={readOnlyReasonOf(entitlement) === 'deactivated'}
        onChanged={refresh}
      />
    </>
  );
}

interface SectionProps<V> {
  companyId: CompanyId;
  canWrite: boolean;
  live: Versioned<V>;
  readServer: () => Promise<Versioned<V>>;
  onEntitlementChange: () => void;
}

/**
 * A field's own check runs when focus leaves it, but not when focus goes to a button: the error
 * would appear between mousedown and mouseup, push the button down and swallow the click (seen
 * with "Add unit"). Save checks every field anyway.
 */
const focusMovedToButton = (event: FocusEvent) => event.relatedTarget instanceof HTMLButtonElement;

/** Bumping the returned signal focuses the section's first invalid field. */
function useFocusInvalid() {
  const ref = useRef<HTMLDivElement>(null);
  const [signal, setSignal] = useState(0);
  useEffect(() => {
    if (signal > 0) ref.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [signal]);
  return {
    ref,
    focusInvalid: () => {
      setSignal((n) => n + 1);
    },
  };
}

// Company profile -----------------------------------------------------------------------------

const PROFILE_LABELS: Record<ProfileField, string> = {
  name: 'Company name',
  timezone: 'Time zone',
};

function describeProfile(values: ProfileValues): string[] {
  return [`Name: ${values.name}`, `Time zone: ${timeZoneLabel(values.timezone)}`];
}

function ProfileSection({
  companyId,
  canWrite,
  live,
  readServer,
  onEntitlementChange,
}: SectionProps<ProfileValues>) {
  const section = useSection({
    live,
    toDraft: profileDraft,
    diff: profileChanges,
    send: (expectedVersion, changes) => updateCompany(companyId, expectedVersion, changes),
    readServer,
    onEntitlementChange,
  });
  const [errors, setErrors] = useState<Partial<Record<ProfileField, string>>>({});
  const { ref, focusInvalid } = useFocusInvalid();
  const { draft } = section;
  const zones = useMemo(() => timeZoneOptions(draft.timezone), [draft.timezone]);

  const set = (field: ProfileField, value: string) => {
    section.edit((current) => ({ ...current, [field]: value }));
  };
  const checkField = (field: ProfileField) => {
    const result = parseProfile(draft);
    setErrors((current) => ({ ...current, [field]: result.ok ? undefined : result.errors[field] }));
  };
  const text = (field: ProfileField, extra: { hint?: string; autoComplete?: string } = {}) => (
    <TextField
      label={PROFILE_LABELS[field]}
      value={draft[field]}
      error={errors[field]}
      onChange={(event) => {
        set(field, event.target.value);
      }}
      onBlur={(event) => {
        if (focusMovedToButton(event)) return;
        checkField(field);
      }}
      {...extra}
    />
  );

  return (
    <div ref={ref}>
      <SectionFrame
        id="profile"
        title="Company profile"
        canWrite={canWrite}
        controller={section}
        describe={describeProfile}
        onSubmit={() => {
          const result = parseProfile(draft);
          if (!result.ok) {
            setErrors(result.errors);
            focusInvalid();
            return;
          }
          setErrors({});
          void section.save(result.value);
        }}
      >
        {text('name', { autoComplete: 'organization' })}
        <SelectField
          label={PROFILE_LABELS.timezone}
          hint="Dates in Pilotbin, like trial and invite expiry, are shown in this zone."
          value={draft.timezone}
          error={errors.timezone}
          onChange={(event) => {
            set('timezone', event.target.value);
          }}
        >
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {timeZoneLabel(zone)}
            </option>
          ))}
        </SelectField>
      </SectionFrame>
    </div>
  );
}

// Currency (D-136) ---------------------------------------------------------------------------

/** Under the select (§17 Q3): no dialog, no lock, no confirm. */
export const CURRENCY_LINE = "Costs already entered keep their numbers; they aren't converted.";

const describeCurrency = (currency: Currency) => [`Currency: ${currencyLabel(currency)}`];

/**
 * The company's currency, its own section right under the profile: it is a setting
 * (updateCompanySettings), and the profile is updateCompany, so one Save never calls both.
 */
function CurrencySection({
  companyId,
  canWrite,
  live,
  readServer,
  onEntitlementChange,
}: SectionProps<Currency>) {
  const section = useSection({
    live,
    toDraft: (currency: Currency) => currency,
    diff: currencyChanges,
    send: (expectedVersion, changes) => updateCompanySettings(companyId, expectedVersion, changes),
    readServer,
    onEntitlementChange,
  });
  return (
    <SectionFrame
      id="currency"
      title="Currency"
      canWrite={canWrite}
      controller={section}
      describe={describeCurrency}
      onSubmit={() => void section.save(section.draft)}
    >
      <SelectField
        label="Currency"
        hint={CURRENCY_LINE}
        value={section.draft}
        disabled={!canWrite}
        onChange={(event) => {
          const parsed = currencySchema.safeParse(event.target.value);
          if (parsed.success) section.edit(() => parsed.data);
        }}
      >
        {CURRENCIES.map((currency) => (
          <option key={currency} value={currency}>
            {currencyLabel(currency)}
          </option>
        ))}
      </SelectField>
    </SectionFrame>
  );
}

// Stock ---------------------------------------------------------------------------------------

const describeStock = (allow: boolean) => [`Stock can go below zero: ${allow ? 'On' : 'Off'}`];

function StockSection({
  companyId,
  canWrite,
  live,
  readServer,
  onEntitlementChange,
}: SectionProps<boolean>) {
  const section = useSection({
    live,
    toDraft: (allow: boolean) => allow,
    diff: stockChanges,
    send: (expectedVersion, changes) => updateCompanySettings(companyId, expectedVersion, changes),
    readServer,
    onEntitlementChange,
  });
  return (
    <SectionFrame
      id="stock"
      title="Stock"
      canWrite={canWrite}
      controller={section}
      describe={describeStock}
      onSubmit={() => void section.save(section.draft)}
    >
      <Switch
        label="Allow stock to go below zero"
        description="When on, taking out more than is in stock is recorded and the quantity goes negative. When off, it is refused."
        checked={section.draft}
        disabled={!canWrite}
        onChange={(checked) => {
          section.edit(() => checked);
        }}
      />
    </SectionFrame>
  );
}

// Follow-up timing ----------------------------------------------------------------------------

const FOLLOW_UP_LABELS: Record<FollowUpField, string> = {
  minDaysBeforeFirst: 'Wait before allowing a follow-up (days)',
  minDaysBetween: 'Days between follow-ups',
  maxPerRequest: 'Follow-ups per report, at most',
};

/** Said under a field, before its range (D-126). */
const FOLLOW_UP_HELP: Partial<Record<FollowUpField, string>> = {
  minDaysBeforeFirst:
    'If a low-stock report has had no answer after this many days, any member can send a reminder to the managers.',
};

function describeFollowUp(values: SectionValues['followUp']): string[] {
  return (Object.keys(FOLLOW_UP_LABELS) as FollowUpField[]).map(
    (field) => `${FOLLOW_UP_LABELS[field]}: ${String(values[field])}`,
  );
}

function FollowUpSection({
  companyId,
  canWrite,
  live,
  readServer,
  onEntitlementChange,
}: SectionProps<SectionValues['followUp']>) {
  const section = useSection({
    live,
    toDraft: followUpDraft,
    diff: followUpChanges,
    send: (expectedVersion, changes) => updateCompanySettings(companyId, expectedVersion, changes),
    readServer,
    onEntitlementChange,
  });
  const [errors, setErrors] = useState<Partial<Record<FollowUpField, string>>>({});
  const { ref, focusInvalid } = useFocusInvalid();
  const draft: FollowUpDraft = section.draft;

  return (
    <div ref={ref}>
      <SectionFrame
        id="follow-up"
        title="Follow-up timing"
        description="Limits for reminders about low-stock reports."
        canWrite={canWrite}
        controller={section}
        describe={describeFollowUp}
        onSubmit={() => {
          const result = parseFollowUp(draft);
          if (!result.ok) {
            setErrors(result.errors);
            focusInvalid();
            return;
          }
          setErrors({});
          void section.save(result.value);
        }}
      >
        <div className="grid gap-4 sm:grid-cols-3">
          {(Object.keys(FOLLOW_UP_LABELS) as FollowUpField[]).map((field): ReactNode => (
            <TextField
              key={field}
              label={FOLLOW_UP_LABELS[field]}
              hint={`${FOLLOW_UP_HELP[field] === undefined ? '' : `${FOLLOW_UP_HELP[field]} `}${String(
                FOLLOW_UP_RANGE[field][0],
              )} to ${String(FOLLOW_UP_RANGE[field][1])}${field === 'maxPerRequest' ? '' : ' days'}.`}
              inputMode="numeric"
              value={draft[field]}
              error={errors[field]}
              onChange={(event) => {
                section.edit((current) => ({ ...current, [field]: event.target.value }));
              }}
              onBlur={(event) => {
                if (focusMovedToButton(event)) return;
                const result = parseFollowUp(draft);
                setErrors((current) => ({
                  ...current,
                  [field]: result.ok ? undefined : result.errors[field],
                }));
              }}
            />
          ))}
        </div>
      </SectionFrame>
    </div>
  );
}
