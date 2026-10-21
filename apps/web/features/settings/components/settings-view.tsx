'use client';

import { MAX_PRECISION, MAX_UNITS, type CompanyId, type Unit } from '@pilotbin/shared';
import { useEffect, useMemo, useRef, useState, type FocusEvent, type ReactNode } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { SelectField } from '../../../components/ui/select-field';
import { Switch } from '../../../components/ui/switch';
import { TextField } from '../../../components/ui/text-field';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyEntitlement, writesAllowed } from '../../company/entitlement-context';
import {
  readCompanyFromServer,
  updateCompany,
  updateCompanySettings,
} from '../api/settings-client';
import { useCompanySettings } from '../queries/use-company-settings';
import { SETTINGS_MESSAGES } from '../settings-errors';
import {
  ADDRESS_FIELDS,
  FOLLOW_UP_RANGE,
  followUpDraft,
  parseFollowUp,
  parseProfile,
  parseUnits,
  profileDraft,
  type FollowUpDraft,
  type FollowUpField,
  type ProfileField,
  type UnitRow,
} from '../settings-forms';
import {
  followUpChanges,
  profileChanges,
  sectionValues,
  stockChanges,
  unitsChanges,
  type ProfileValues,
  type SectionKey,
  type SectionValues,
  type Versioned,
} from '../settings-model';
import { timeZoneLabel, timeZoneOptions } from '../time-zones';
import { SectionFrame, useSection } from './section';

/**
 * /c/settings/ (D-068 §5), managers only. Four sections, each its own form and Save: the company
 * profile (updateCompany), units, stock, and follow-up timing (updateCompanySettings). Every
 * save carries the version the section started from; see useSection and saveWithRebase. In a
 * read-only company the fields are disabled and Save is gone. The callables decide everything;
 * an employee who reaches this page gets a notice and no form.
 */
export function SettingsView() {
  const { companyId, role } = useActiveCompany();
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <h1 className="text-2xl leading-tight font-bold text-fg sm:text-3xl">Settings</h1>
      {role === 'manager' ? (
        <Settings companyId={companyId} />
      ) : (
        <FormAlert tone="info">{SETTINGS_MESSAGES.managersOnly}</FormAlert>
      )}
    </main>
  );
}

function Settings({ companyId }: { companyId: CompanyId }) {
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
      {!canWrite ? <FormAlert tone="warning">{SETTINGS_MESSAGES.readOnly}</FormAlert> : null}
      <ProfileSection {...common} live={live('profile')} readServer={readServer('profile')} />
      <UnitsSection {...common} live={live('units')} readServer={readServer('units')} />
      <StockSection {...common} live={live('stock')} readServer={readServer('stock')} />
      <FollowUpSection {...common} live={live('followUp')} readServer={readServer('followUp')} />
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
  phone: 'Phone (optional)',
  line1: 'Address line 1',
  line2: 'Address line 2 (optional)',
  city: 'City',
  region: 'Province or state (optional)',
  postalCode: 'Postal code (optional)',
  country: 'Country',
};

const formatAddress = (address: ProfileValues['address']) =>
  address === null
    ? 'none'
    : [address.line1, address.line2, address.city, address.region, address.postalCode]
        .filter(Boolean)
        .concat(address.country)
        .join(', ');

function describeProfile(values: ProfileValues): string[] {
  return [
    `Name: ${values.name}`,
    `Time zone: ${timeZoneLabel(values.timezone)}`,
    `Phone: ${values.phone ?? 'none'}`,
    `Address: ${formatAddress(values.address)}`,
  ];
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
  const hasAddress = ADDRESS_FIELDS.some((field) => draft[field] !== '');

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
        {text('phone', { hint: 'Leave it empty to remove it.', autoComplete: 'tel' })}
        <fieldset className="flex flex-col gap-4">
          <legend className="mb-1 font-semibold text-fg">Address (optional)</legend>
          {text('line1', { autoComplete: 'address-line1' })}
          {text('line2', { autoComplete: 'address-line2' })}
          <div className="grid gap-4 sm:grid-cols-2">
            {text('city', { autoComplete: 'address-level2' })}
            {text('region', { autoComplete: 'address-level1' })}
            {text('postalCode', { autoComplete: 'postal-code' })}
            {text('country', { hint: 'Two letters, like CA.', autoComplete: 'country' })}
          </div>
          {hasAddress && canWrite ? (
            <Button
              variant="link"
              className="sm:w-auto sm:self-start"
              onClick={() => {
                section.edit((current) => ({
                  ...current,
                  ...Object.fromEntries(ADDRESS_FIELDS.map((field) => [field, ''])),
                }));
                setErrors((current) => ({
                  ...current,
                  ...Object.fromEntries(ADDRESS_FIELDS.map((field) => [field, undefined])),
                }));
              }}
            >
              Clear address
            </Button>
          ) : null}
        </fieldset>
      </SectionFrame>
    </div>
  );
}

// Units ---------------------------------------------------------------------------------------

const PRECISION_EXAMPLE = ['5', '2.5', '1.25', '0.125'] as const;
const PRECISIONS = Array.from({ length: MAX_PRECISION + 1 }, (_, n) => n);

/** Row keys from the live list are positional, so an untouched list renders the same rows. */
const unitRows = (units: Unit[]): UnitRow[] =>
  units.map((unit, index) => ({ key: `u${String(index)}`, ...unit }));

function describeUnits(units: Unit[]): string[] {
  const shown = units.slice(0, 8).map((u) => `${u.label} (${String(u.precision)})`);
  const more = units.length - shown.length;
  return [
    `${String(units.length)} ${units.length === 1 ? 'unit' : 'units'}`,
    shown.join(', ') + (more > 0 ? `, and ${String(more)} more` : ''),
  ];
}

function UnitsSection({
  companyId,
  canWrite,
  live,
  readServer,
  onEntitlementChange,
}: SectionProps<Unit[]>) {
  const section = useSection({
    live,
    toDraft: unitRows,
    diff: unitsChanges,
    send: (expectedVersion, changes) => updateCompanySettings(companyId, expectedVersion, changes),
    readServer,
    onEntitlementChange,
  });
  const rows = section.draft;
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [listError, setListError] = useState<string | undefined>(undefined);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const nextKey = useRef(0);
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const { ref, focusInvalid } = useFocusInvalid();

  useEffect(() => {
    if (focusKey === null) return;
    (
      inputs.current.get(focusKey) ??
      ref.current?.querySelector<HTMLButtonElement>('[data-add-unit]')
    )?.focus();
    setFocusKey(null);
  }, [focusKey, rows, ref]);

  const errorsFrom = (list: UnitRow[]) => {
    const result = parseUnits(list);
    return {
      result,
      byKey: Object.fromEntries(
        list.map((row, i) => [row.key, result.ok ? undefined : result.rowErrors[i]]),
      ),
    };
  };

  const update = (key: string, change: Partial<UnitRow>) => {
    section.edit((current) =>
      current.map((row) => (row.key === key ? { ...row, ...change } : row)),
    );
  };

  return (
    <div ref={ref}>
      <SectionFrame
        id="units"
        title="Units"
        description="The units items can be counted in. Changing or removing a unit doesn't change items that already use it."
        canWrite={canWrite}
        controller={section}
        describe={describeUnits}
        onSubmit={() => {
          const { result, byKey } = errorsFrom(rows);
          setErrors(byKey);
          if (!result.ok) {
            setListError(result.listError);
            focusInvalid();
            return;
          }
          setListError(undefined);
          void section.save(result.value);
        }}
      >
        <p className="text-sm text-fg-muted">
          Decimal places is the default for new items in that unit: 2 allows quantities like 1.25.
        </p>
        {listError ? <FormAlert tone="error">{listError}</FormAlert> : null}
        {/* Visible column headers; each field also has its own screen-reader label. */}
        <div aria-hidden="true" className="flex gap-2 text-sm font-semibold text-fg">
          <span className="min-w-0 flex-1">Unit</span>
          <span className="w-32 flex-none sm:w-40">Decimal places</span>
          <span className="w-12 flex-none" />
        </div>
        <ol className="flex flex-col gap-2">
          {rows.map((row, index) => {
            const n = String(index + 1);
            return (
              <li key={row.key} className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <TextField
                    ref={(element) => {
                      if (element) inputs.current.set(row.key, element);
                      else inputs.current.delete(row.key);
                    }}
                    label={`Unit ${n}`}
                    hideLabel
                    value={row.label}
                    error={errors[row.key]}
                    onChange={(event) => {
                      update(row.key, { label: event.target.value });
                    }}
                    onBlur={(event) => {
                      if (focusMovedToButton(event)) return;
                      const { byKey } = errorsFrom(rows);
                      setErrors((current) => ({ ...current, [row.key]: byKey[row.key] }));
                    }}
                  />
                </div>
                <div className="w-32 flex-none sm:w-40">
                  <SelectField
                    label={`Decimal places for unit ${n}`}
                    hideLabel
                    value={String(row.precision)}
                    onChange={(event) => {
                      update(row.key, { precision: Number(event.target.value) });
                    }}
                  >
                    {PRECISIONS.map((p) => (
                      <option key={p} value={p}>
                        {`${String(p)} (${PRECISION_EXAMPLE[p] ?? ''})`}
                      </option>
                    ))}
                  </SelectField>
                </div>
                <button
                  type="button"
                  aria-label={`Remove unit ${n}${row.label.trim() ? ` (${row.label.trim()})` : ''}`}
                  disabled={rows.length <= 1}
                  className="grid size-12 flex-none place-items-center rounded-control border border-border-strong bg-surface text-fg hover:enabled:bg-surface-sunken disabled:border-transparent disabled:bg-disabled-bg disabled:text-disabled-fg"
                  onClick={() => {
                    const remaining = rows.filter((r) => r.key !== row.key);
                    section.edit(() => remaining);
                    setErrors((current) => ({ ...current, [row.key]: undefined }));
                    setFocusKey(remaining[index]?.key ?? remaining[index - 1]?.key ?? 'add');
                  }}
                >
                  <CloseIcon />
                </button>
              </li>
            );
          })}
        </ol>
        <Button
          data-add-unit
          variant="secondary"
          className="sm:w-auto sm:self-start"
          disabled={rows.length >= MAX_UNITS}
          aria-describedby={rows.length >= MAX_UNITS ? 'units-max' : undefined}
          onClick={() => {
            nextKey.current += 1;
            const key = `n${String(nextKey.current)}`;
            section.edit((current) => [...current, { key, label: '', precision: 0 }]);
            setFocusKey(key);
          }}
        >
          Add unit
        </Button>
        {rows.length >= MAX_UNITS ? (
          <p id="units-max" className="text-sm text-fg-muted">
            The list holds at most {MAX_UNITS} units.
          </p>
        ) : null}
      </SectionFrame>
    </div>
  );
}

function CloseIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className="size-5">
      <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
    </svg>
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
  minHoursBeforeFirst: 'Hours before the first follow-up',
  minHoursBetween: 'Hours between follow-ups',
  maxPerRequest: 'Follow-ups per request, at most',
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
        description="Limits for reminders about open requests."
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
              hint={`${String(FOLLOW_UP_RANGE[field][0])} to ${String(FOLLOW_UP_RANGE[field][1])}.`}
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
