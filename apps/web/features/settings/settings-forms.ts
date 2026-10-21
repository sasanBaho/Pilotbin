import {
  companyAddressSchema,
  companyNameSchema,
  companyPhoneSchema,
  FOLLOW_UP_MAX_HOURS,
  FOLLOW_UP_MAX_PER_REQUEST,
  followUpSettingsSchema,
  MAX_UNITS,
  timeZoneSchema,
  UNIT_LABEL_MAX_LENGTH,
  unitLabelSchema,
  unitListSchema,
  type FollowUpSettings,
  type Unit,
} from '@pilotbin/shared';

import type { ProfileValues } from './settings-model';

/**
 * What each settings form holds while being edited (strings, as typed) and how it becomes the
 * values a callable accepts. Every rule is the shared schema's (D-067), so the browser and the
 * server agree; the browser only checks first and words the errors.
 */
export type Parsed<V, F extends string> =
  { ok: true; value: V } | { ok: false; errors: Partial<Record<F, string>> };

// Profile -------------------------------------------------------------------------------------

export const ADDRESS_FIELDS = [
  'line1',
  'line2',
  'city',
  'region',
  'postalCode',
  'country',
] as const;
type AddressField = (typeof ADDRESS_FIELDS)[number];
export type ProfileField = 'name' | 'timezone' | 'phone' | AddressField;
export type ProfileDraft = Record<ProfileField, string>;

export function profileDraft(values: ProfileValues): ProfileDraft {
  const address = values.address;
  return {
    name: values.name,
    timezone: values.timezone,
    phone: values.phone ?? '',
    line1: address?.line1 ?? '',
    line2: address?.line2 ?? '',
    city: address?.city ?? '',
    region: address?.region ?? '',
    postalCode: address?.postalCode ?? '',
    country: address?.country ?? '',
  };
}

/** Empty phone or an all-empty address means "none" (cleared). */
export function parseProfile(draft: ProfileDraft): Parsed<ProfileValues, ProfileField> {
  const errors: Partial<Record<ProfileField, string>> = {};
  const name = companyNameSchema.safeParse(draft.name);
  if (!name.success) errors.name = name.error.issues[0]?.message ?? 'Enter a company name.';
  const timezone = timeZoneSchema.safeParse(draft.timezone);
  if (!timezone.success) errors.timezone = 'Choose a time zone.';

  let phone: string | null = null;
  if (draft.phone.trim() !== '') {
    const parsed = companyPhoneSchema.safeParse(draft.phone);
    if (parsed.success) phone = parsed.data;
    else errors.phone = parsed.error.issues[0]?.message ?? 'Enter a phone number.';
  }

  let address: ProfileValues['address'] = null;
  if (ADDRESS_FIELDS.some((field) => draft[field].trim() !== '')) {
    const input = Object.fromEntries(
      ADDRESS_FIELDS.filter((field) => draft[field].trim() !== '').map((field) => [
        field,
        draft[field],
      ]),
    );
    const parsed = companyAddressSchema.safeParse(input);
    if (parsed.success) {
      address = parsed.data;
    } else {
      for (const issue of parsed.error.issues) {
        const field = issue.path[0] as AddressField | undefined;
        if (field !== undefined && errors[field] === undefined) {
          errors[field] = issue.code === 'invalid_type' ? 'Required.' : issue.message;
        }
      }
    }
  }

  if (!name.success || !timezone.success || Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: { name: name.data, timezone: timezone.data, phone, address } };
}

// Units ---------------------------------------------------------------------------------------

export interface UnitRow {
  /** Stable React key for the row; never sent. */
  key: string;
  label: string;
  precision: number;
}

export type UnitsParsed =
  | { ok: true; value: Unit[] }
  | { ok: false; rowErrors: Array<string | undefined>; listError?: string };

const normalizeLabel = (label: string) => label.normalize('NFKC').replace(/\s+/g, ' ').trim();

/** One label on its own: empty, too long, control characters, or a spreadsheet formula start. */
export function unitLabelError(label: string): string | undefined {
  const normalized = normalizeLabel(label);
  if (normalized === '') return 'Enter a unit name, or remove this row.';
  if (normalized.length > UNIT_LABEL_MAX_LENGTH) {
    return `Use at most ${String(UNIT_LABEL_MAX_LENGTH)} characters.`;
  }
  const parsed = unitLabelSchema.safeParse(label);
  return parsed.success ? undefined : (parsed.error.issues[0]?.message ?? 'Check this unit.');
}

/**
 * The whole list (shared unitListSchema): 1–100 rows, each label valid, labels unique ignoring
 * case. A repeated label is marked on its later rows.
 */
export function parseUnits(rows: UnitRow[]): UnitsParsed {
  const seen = new Set<string>();
  const rowErrors = rows.map((row) => {
    const error = unitLabelError(row.label);
    if (error !== undefined) return error;
    const key = normalizeLabel(row.label).toLowerCase();
    if (seen.has(key)) return 'This unit is already in the list.';
    seen.add(key);
    return undefined;
  });
  let listError: string | undefined;
  if (rows.length === 0) listError = 'Keep at least one unit.';
  else if (rows.length > MAX_UNITS) listError = `Use at most ${String(MAX_UNITS)} units.`;
  if (listError !== undefined || rowErrors.some((e) => e !== undefined)) {
    return listError === undefined ? { ok: false, rowErrors } : { ok: false, rowErrors, listError };
  }
  const parsed = unitListSchema.safeParse(
    rows.map(({ label, precision }) => ({ label, precision })),
  );
  if (!parsed.success) return { ok: false, rowErrors, listError: 'Check the units.' };
  return { ok: true, value: parsed.data };
}

// Follow-up timing ----------------------------------------------------------------------------

export type FollowUpField = keyof FollowUpSettings;
export type FollowUpDraft = Record<FollowUpField, string>;

export const FOLLOW_UP_RANGE: Record<FollowUpField, readonly [number, number]> = {
  minHoursBeforeFirst: [1, FOLLOW_UP_MAX_HOURS],
  minHoursBetween: [1, FOLLOW_UP_MAX_HOURS],
  maxPerRequest: [0, FOLLOW_UP_MAX_PER_REQUEST],
};

export const followUpDraft = (values: FollowUpSettings): FollowUpDraft => ({
  minHoursBeforeFirst: String(values.minHoursBeforeFirst),
  minHoursBetween: String(values.minHoursBetween),
  maxPerRequest: String(values.maxPerRequest),
});

export function parseFollowUp(draft: FollowUpDraft): Parsed<FollowUpSettings, FollowUpField> {
  const errors: Partial<Record<FollowUpField, string>> = {};
  const value: Partial<FollowUpSettings> = {};
  for (const field of Object.keys(FOLLOW_UP_RANGE) as FollowUpField[]) {
    const [min, max] = FOLLOW_UP_RANGE[field];
    const text = draft[field].trim();
    const number = /^\d{1,6}$/.test(text) ? Number(text) : Number.NaN;
    const parsed = followUpSettingsSchema.shape[field].safeParse(number);
    if (parsed.success) value[field] = parsed.data;
    else errors[field] = `Enter a whole number from ${String(min)} to ${String(max)}.`;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const parsed = followUpSettingsSchema.safeParse(value);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, errors };
}
