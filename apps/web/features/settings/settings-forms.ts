import {
  companyNameSchema,
  FOLLOW_UP_MAX_DAYS,
  FOLLOW_UP_MAX_PER_REQUEST,
  followUpSettingsSchema,
  timeZoneSchema,
  type FollowUpSettings,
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

export type ProfileField = 'name' | 'timezone';
export type ProfileDraft = Record<ProfileField, string>;

export const profileDraft = (values: ProfileValues): ProfileDraft => ({
  name: values.name,
  timezone: values.timezone,
});

export function parseProfile(draft: ProfileDraft): Parsed<ProfileValues, ProfileField> {
  const errors: Partial<Record<ProfileField, string>> = {};
  const name = companyNameSchema.safeParse(draft.name);
  if (!name.success) errors.name = name.error.issues[0]?.message ?? 'Enter a company name.';
  const timezone = timeZoneSchema.safeParse(draft.timezone);
  if (!timezone.success) errors.timezone = 'Choose a time zone.';
  if (!name.success || !timezone.success) return { ok: false, errors };
  return { ok: true, value: { name: name.data, timezone: timezone.data } };
}

// Follow-up timing ----------------------------------------------------------------------------

export type FollowUpField = keyof FollowUpSettings;
export type FollowUpDraft = Record<FollowUpField, string>;

export const FOLLOW_UP_RANGE: Record<FollowUpField, readonly [number, number]> = {
  minDaysBeforeFirst: [1, FOLLOW_UP_MAX_DAYS],
  minDaysBetween: [1, FOLLOW_UP_MAX_DAYS],
  maxPerRequest: [0, FOLLOW_UP_MAX_PER_REQUEST],
};

export const followUpDraft = (values: FollowUpSettings): FollowUpDraft => ({
  minDaysBeforeFirst: String(values.minDaysBeforeFirst),
  minDaysBetween: String(values.minDaysBetween),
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
