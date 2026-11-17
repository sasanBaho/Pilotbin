'use client';

import {
  CURRENCIES,
  currencyLabel,
  currencySchema,
  type CompanyId,
  type Currency,
} from '@pilotbin/shared';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
} from 'react';

import { FormAlert } from '../../../components/ui/form-alert';
import { SelectField } from '../../../components/ui/select-field';
import { Switch } from '../../../components/ui/switch';
import { TextField } from '../../../components/ui/text-field';
import { ROUTES } from '../../../lib/routes/app-routes';
import { premiumPlacesLeft } from '../../billing/billing-text';
import { BillingSection } from '../../billing/components/billing-view';
import { useSubscription } from '../../billing/queries/use-subscription';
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
import { MyNotificationsSection } from './my-notifications-section';
import { CardFrame, Part, UnsavedContext, useSection } from './section';
import { useCompanyHeader } from '../../company/queries/use-company-name';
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
/** Settings → Billing and plan (D-178; a card in Settings since 2026-11-16), managers. */
export const BILLING_LINK = 'Billing and plan';

export function SettingsView() {
  const { companyId, role } = useActiveCompany();
  const { name } = useCompanyHeader(companyId);
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-5">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-3xl leading-tight font-extrabold tracking-tight text-fg sm:text-4xl">
          Settings
        </h1>
        <p className="text-fg-muted">{settingsIntro(name)}</p>
      </div>
      {role === 'manager' ? (
        <Settings companyId={companyId} />
      ) : (
        <FormAlert tone="info">{SETTINGS_MESSAGES.managersOnly}</FormAlert>
      )}
    </main>
  );
}

/** "How North York Print Co. runs in Pilotbin", or without the name while it loads. */
export const settingsIntro = (name: string | null) =>
  name === null || name === ''
    ? 'How your company runs in Pilotbin'
    : `How ${name} runs in Pilotbin`;

/** The cards, for the jump links (D-158). */
const CARDS = [
  { id: 'company', label: 'Company' },
  { id: 'stock', label: 'Stock and follow-ups' },
  { id: 'employees', label: 'Employees' },
  { id: 'notifications', label: 'My notifications' },
  // Billing inside Settings (owner, 2026-11-16), under My notifications.
  { id: 'billing', label: BILLING_LINK },
  { id: 'status', label: 'Company status' },
] as const;

type CardId = (typeof CARDS)[number]['id'];

const isCardId = (value: string): value is CardId => CARDS.some((card) => card.id === value);

/** The section in the address (`#billing`); the old jump links' `#settings-billing` too. */
function cardFromHash(hash: string): CardId {
  const id = hash.replace(/^#/, '').replace(/^settings-/, '');
  return isCardId(id) ? id : 'company';
}

/**
 * One section at a time (owner, 2026-11-16): the menu's choice is in the address, so a section
 * can be linked to and Back returns to the previous one.
 */
function useActiveCard(): CardId {
  const [active, setActive] = useState<CardId>(() =>
    typeof window === 'undefined' ? 'company' : cardFromHash(window.location.hash),
  );
  useEffect(() => {
    const follow = () => {
      setActive(cardFromHash(window.location.hash));
    };
    follow();
    window.addEventListener('hashchange', follow);
    return () => {
      window.removeEventListener('hashchange', follow);
    };
  }, []);
  return active;
}

/**
 * Unsaved edits in Settings (owner, 2026-11-16): leaving the page asks first. Closing or reloading
 * the tab gets the browser's own question; a link inside the app gets ours. Moving between the
 * sections keeps the edits, so it never asks.
 */
function useLeaveGuard(unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return undefined;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(link instanceof HTMLAnchorElement) || link.target === '_blank') return;
      const to = new URL(link.href, window.location.href);
      const here = new URL(window.location.href);
      // Another section of Settings: the edits stay.
      if (to.origin === here.origin && to.pathname === here.pathname && to.search === here.search) {
        return;
      }
      if (window.confirm(SETTINGS_MESSAGES.leaveUnsaved)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('click', click, true);
    };
  }, [unsaved]);
}

/**
 * The sections (D-158; one at a time since 2026-11-16): a scrolling row of pills on a phone, a
 * column beside the section from 1024 px that stays in view. The open one is underlined in orange
 * and marked for screen readers; one with unsaved edits has an orange dot.
 */
function SettingsNav({ active, unsaved }: { active: CardId; unsaved: Record<string, boolean> }) {
  return (
    <nav aria-label="Settings sections" className="lg:sticky lg:top-6 lg:self-start">
      <ul className="-mx-4 flex gap-2 overflow-x-auto px-4 py-0.5 lg:mx-0 lg:flex-col lg:gap-1 lg:overflow-visible lg:px-0">
        {CARDS.map((card) => {
          const current = card.id === active;
          return (
            <li key={card.id} className="flex-none">
              <a
                href={`#${card.id}`}
                aria-current={current ? 'page' : undefined}
                className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-bold whitespace-nowrap hover:bg-surface-sunken lg:flex lg:border-transparent lg:bg-transparent lg:text-base lg:hover:bg-surface lg:hover:text-fg ${
                  current
                    ? 'border-attention bg-surface text-fg underline decoration-attention decoration-[3px] underline-offset-[6px] lg:font-extrabold'
                    : 'border-control-border bg-surface text-fg lg:font-semibold lg:text-fg-muted'
                }`}
              >
                {card.label}
                {unsaved[card.id] === true ? (
                  <>
                    <span
                      aria-hidden="true"
                      className="size-2 flex-none rounded-full bg-attention"
                    />
                    <span className="sr-only">{`, ${SETTINGS_MESSAGES.unsavedTab}`}</span>
                  </>
                ) : null}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function Settings({ companyId }: { companyId: CompanyId }) {
  const readOnly = useReadOnlyText();
  const company = useCompanySettings(companyId);
  const { entitlement, refresh } = useCompanyEntitlement();
  const canWrite = writesAllowed(entitlement);
  const active = useActiveCard();
  const [unsaved, setUnsaved] = useState<Record<string, boolean>>({});
  const report = useCallback((cardId: string, dirty: boolean) => {
    setUnsaved((current) =>
      (current[cardId] ?? false) === dirty ? current : { ...current, [cardId]: dirty },
    );
  }, []);
  useLeaveGuard(Object.values(unsaved).some(Boolean));
  // Billing and plan loads the plans from Stripe: only once it's first opened, then kept.
  const [billingOpened, setBillingOpened] = useState(false);
  useEffect(() => {
    if (active === 'billing') setBillingOpened(true);
  }, [active]);
  const panel = (id: CardId, card: ReactNode) => (
    <div key={id} hidden={active !== id}>
      {card}
    </div>
  );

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
    <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:items-start lg:gap-7">
      <SettingsNav active={active} unsaved={unsaved} />
      <div className="flex min-w-0 flex-col gap-5">
        {!canWrite ? <FormAlert tone="warning">{readOnly('settings')}</FormAlert> : null}
        <UnsavedContext value={report}>
          {panel(
            'company',
            <CompanyCard
              {...common}
              live={live('profile')}
              readServer={readServer('profile')}
              liveCurrency={live('currency')}
              readCurrency={readServer('currency')}
            />,
          )}
          {panel(
            'stock',
            <StockCard
              {...common}
              live={live('stock')}
              readServer={readServer('stock')}
              liveFollowUp={live('followUp')}
              readFollowUp={readServer('followUp')}
            />,
          )}
          {panel(
            'employees',
            <EmployeesSection
              {...common}
              live={live('employees')}
              readServer={readServer('employees')}
            />,
          )}
        </UnsavedContext>
        {panel('notifications', <MyNotificationsSection companyId={companyId} />)}
        {panel(
          'billing',
          billingOpened ? <BillingSection companyId={companyId} title={BILLING_LINK} /> : null,
        )}
        {panel(
          'status',
          <LifecycleSection
            companyId={companyId}
            name={values.profile.name}
            deactivated={readOnlyReasonOf(entitlement) === 'deactivated'}
            paid={
              entitlement.state === 'ready' &&
              (entitlement.value.subscriptionStatus === 'active' ||
                entitlement.value.subscriptionStatus === 'past_due')
            }
            onChanged={refresh}
          />,
        )}
      </div>
    </div>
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

/**
 * The Company card (D-158): the profile (name and time zone, updateCompany) and the currency
 * (a setting, updateCompanySettings), each saved by its own callable with its own version; one
 * Save saves whichever has edits.
 */
function CompanyCard({
  companyId,
  canWrite,
  live,
  readServer,
  liveCurrency,
  readCurrency,
  onEntitlementChange,
}: SectionProps<ProfileValues> & {
  liveCurrency: Versioned<Currency>;
  readCurrency: () => Promise<Versioned<Currency>>;
}) {
  const section = useSection({
    live,
    toDraft: profileDraft,
    diff: profileChanges,
    send: (expectedVersion, changes) => updateCompany(companyId, expectedVersion, changes),
    readServer,
    onEntitlementChange,
  });
  const currency = useSection({
    live: liveCurrency,
    toDraft: (value: Currency) => value,
    diff: currencyChanges,
    send: (expectedVersion, changes) => updateCompanySettings(companyId, expectedVersion, changes),
    readServer: readCurrency,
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

  return (
    <div ref={ref}>
      <CardFrame
        id="company"
        title="Company"
        description="Your name, the clock Pilotbin uses for dates, and your currency."
        canWrite={canWrite}
        onDiscard={() => {
          setErrors({});
        }}
        action={<CreateCompanyLink companyId={companyId} />}
        parts={[
          {
            controller: section,
            submit: () => {
              const result = parseProfile(draft);
              if (!result.ok) {
                setErrors(result.errors);
                focusInvalid();
                return;
              }
              setErrors({});
              void section.save(result.value);
            },
          },
          { controller: currency, submit: () => void currency.save(currency.draft) },
        ]}
      >
        <Part
          legend="Company profile"
          canWrite={canWrite}
          controller={section}
          describe={describeProfile}
          className="pb-2 sm:pb-2"
        >
          <TextField
            label={PROFILE_LABELS.name}
            value={draft.name}
            error={errors.name}
            autoComplete="organization"
            onChange={(event) => {
              set('name', event.target.value);
            }}
            onBlur={(event) => {
              if (focusMovedToButton(event)) return;
              checkField('name');
            }}
          />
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
        </Part>
        <Part
          legend="Currency"
          canWrite={canWrite}
          controller={currency}
          describe={describeCurrency}
          className="pt-2 sm:pt-2 pb-5 sm:pb-6"
        >
          <SelectField
            label="Currency"
            hint={CURRENCY_LINE}
            value={currency.draft}
            disabled={!canWrite}
            onChange={(event) => {
              const parsed = currencySchema.safeParse(event.target.value);
              if (parsed.success) currency.edit(() => parsed.data);
            }}
          >
            {CURRENCIES.map((code) => (
              <option key={code} value={code}>
                {currencyLabel(code)}
              </option>
            ))}
          </SelectField>
        </Part>
      </CardFrame>
    </div>
  );
}

/**
 * D-200: beside Save in the Company card, while this company's own Premium is paid and can still
 * include another company: opens "Create another company" on the company list. The subscription
 * is read only for a Premium company (one listener; managers may read it).
 */
function CreateCompanyLink({ companyId }: { companyId: CompanyId }) {
  const { entitlement } = useCompanyEntitlement();
  const premium = entitlement.state === 'ready' && entitlement.value.plan?.planId === 'premium';
  const sub = useSubscription(companyId, premium);
  if (!premium || sub.state !== 'ready' || premiumPlacesLeft(sub.subscription, Date.now()) === 0) {
    return null;
  }
  return (
    <a
      href={`${ROUTES.companies}?create=1`}
      className="inline-flex min-h-11 items-center rounded-full border border-border-strong bg-surface px-5 text-sm font-bold text-fg hover:bg-surface-sunken"
    >
      {SETTINGS_MESSAGES.createCompany}
    </a>
  );
}

/** Under the select (§17 Q3): no dialog, no lock, no confirm. */
export const CURRENCY_LINE = "Costs already entered keep their numbers; they aren't converted.";

const describeCurrency = (value: Currency) => [`Currency: ${currencyLabel(value)}`];

// Stock ---------------------------------------------------------------------------------------

const describeStock = (allow: boolean) => [`Stock can go below zero: ${allow ? 'On' : 'Off'}`];

// Follow-up timing ----------------------------------------------------------------------------

const FOLLOW_UP_LABELS: Record<FollowUpField, string> = {
  minDaysBeforeFirst: 'Wait before the first follow-up',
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

/**
 * The Stock and follow-ups card (D-158): the below-zero switch and the follow-up limits, two
 * parts of the company settings saved apart (each with its own version), under one Save.
 */
function StockCard({
  companyId,
  canWrite,
  live,
  readServer,
  liveFollowUp,
  readFollowUp,
  onEntitlementChange,
}: SectionProps<boolean> & {
  liveFollowUp: Versioned<SectionValues['followUp']>;
  readFollowUp: () => Promise<Versioned<SectionValues['followUp']>>;
}) {
  const stock = useSection({
    live,
    toDraft: (allow: boolean) => allow,
    diff: stockChanges,
    send: (expectedVersion, changes) => updateCompanySettings(companyId, expectedVersion, changes),
    readServer,
    onEntitlementChange,
  });
  const section = useSection({
    live: liveFollowUp,
    toDraft: followUpDraft,
    diff: followUpChanges,
    send: (expectedVersion, changes) => updateCompanySettings(companyId, expectedVersion, changes),
    readServer: readFollowUp,
    onEntitlementChange,
  });
  const [errors, setErrors] = useState<Partial<Record<FollowUpField, string>>>({});
  const { ref, focusInvalid } = useFocusInvalid();
  const draft: FollowUpDraft = section.draft;

  return (
    <div ref={ref}>
      <CardFrame
        id="stock"
        title="Stock and follow-ups"
        description="How quantities and low-stock reports behave."
        canWrite={canWrite}
        onDiscard={() => {
          setErrors({});
        }}
        parts={[
          { controller: stock, submit: () => void stock.save(stock.draft) },
          {
            controller: section,
            submit: () => {
              const result = parseFollowUp(draft);
              if (!result.ok) {
                setErrors(result.errors);
                focusInvalid();
                return;
              }
              setErrors({});
              void section.save(result.value);
            },
          },
        ]}
      >
        <Part legend="Stock" canWrite={canWrite} controller={stock} describe={describeStock}>
          <Switch
            label="Allow stock to go below zero"
            description="When on, taking out more than is in stock is recorded and the quantity goes negative. When off, it is refused."
            checked={stock.draft}
            disabled={!canWrite}
            placement="end"
            onChange={(checked) => {
              stock.edit(() => checked);
            }}
          />
        </Part>
        <Part
          legend="Low-stock follow-ups"
          canWrite={canWrite}
          controller={section}
          describe={describeFollowUp}
          className="border-t border-border pb-5 sm:pb-6"
        >
          <h3 className="font-bold text-fg">Low-stock follow-ups</h3>
          <div className="grid gap-4 sm:grid-cols-3">
            {(Object.keys(FOLLOW_UP_LABELS) as FollowUpField[]).map((field): ReactNode => (
              <TextField
                key={field}
                label={FOLLOW_UP_LABELS[field]}
                hint={`${FOLLOW_UP_HELP[field] === undefined ? '' : `${FOLLOW_UP_HELP[field]} `}${String(
                  FOLLOW_UP_RANGE[field][0],
                )} to ${String(FOLLOW_UP_RANGE[field][1])}${field === 'maxPerRequest' ? '' : ' days'}.`}
                suffix={field === 'maxPerRequest' ? 'times' : 'days'}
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
        </Part>
      </CardFrame>
    </div>
  );
}
