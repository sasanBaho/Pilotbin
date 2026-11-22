import { z } from 'zod';

import { timestampSchema, uidSchema } from './common';
import { companyIdSchema } from './ids';

/**
 * Low-stock text messages (D-180 §12, slices S1–S4; D-202): Ultra and Premium, behind
 * `featureFlags.smsAlerts` (off), through Twilio with a verified toll-free number. Since D-202 a
 * text names the item and its quantity, with no link. Each person's number is server-written:
 * no client reads or writes it. The company's choice of who gets texts is on the company document.
 */

/**
 * Canadian geographic area codes (CNAC, 2025): only Canadian mobile numbers at first. Toll-free
 * (8xx) and non-geographic codes are refused.
 */
export const CANADIAN_AREA_CODES: ReadonlySet<string> = new Set([
  '204', '226', '236', '249', '250', '257', '263', '289', '306', '343', '354', '365', '367',
  '368', '382', '403', '416', '418', '428', '431', '437', '438', '450', '468', '474', '506',
  '514', '519', '548', '579', '581', '584', '587', '604', '613', '639', '647', '672', '683',
  '705', '709', '742', '753', '778', '780', '782', '807', '819', '825', '867', '873', '879',
  '902', '905', '942',
]); // prettier-ignore

/** A Canadian number in E.164: +1, an area code, a 7-digit number not starting 0 or 1. */
export const canadianPhoneSchema = z
  .string()
  .regex(/^\+1[2-9][0-9]{2}[2-9][0-9]{6}$/)
  .refine((phone) => CANADIAN_AREA_CODES.has(phone.slice(2, 5)), {
    error: 'Not a Canadian number.',
  });

/**
 * What a person typed ("416 555-0123", "+1 (416) 555 0123", "14165550123") as E.164, or null
 * when it isn't a Canadian number.
 */
export function normalizeCanadianPhone(input: string): string | null {
  if (input.length > 30 || !/^[0-9+().\s-]+$/.test(input)) return null;
  let digits = input.replace(/[^0-9]/g, '');
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  if (digits.length !== 10) return null;
  const phone = `+1${digits}`;
  return canadianPhoneSchema.safeParse(phone).success ? phone : null;
}

/** "+1 416 555 0123": how a number is shown and written into the consent text. */
export function formatPhone(e164: string): string {
  return `${e164.slice(0, 2)} ${e164.slice(2, 5)} ${e164.slice(5, 8)} ${e164.slice(8)}`;
}

/**
 * The consent wording, versioned like the site's forms: the server stores the version, the exact
 * text (with the number) and the time. A new wording is a new version; old ones stay so records
 * stay readable. **(lawyer)**
 */
export const SMS_CONSENT_TEXTS = {
  'sms-2026-11-10':
    'Text me Pilotbin low-stock alerts at {phone}. Up to 10 texts a day. Message and data rates may apply. Reply STOP to stop, HELP for help.',
  /** D-202 (owner, 2026-11-22): for toll-free verification; agreed with an unticked checkbox. */
  'sms-2026-11-22':
    'Text me Pilotbin low-stock alerts (item name and quantity left) at {phone}. Up to 10 texts a day. Message and data rates may apply. Reply HELP for help, STOP to stop. Consent is not required to use Pilotbin.',
} as const;
export type SmsConsentVersion = keyof typeof SMS_CONSENT_TEXTS;
export const SMS_CONSENT_VERSIONS = Object.keys(SMS_CONSENT_TEXTS) as [
  SmsConsentVersion,
  ...SmsConsentVersion[],
];
/** The wording the app shows now. */
export const SMS_CONSENT_VERSION: SmsConsentVersion = 'sms-2026-11-22';

export function smsConsentText(version: SmsConsentVersion, phone: string): string {
  return SMS_CONSENT_TEXTS[version].replace('{phone}', formatPhone(phone));
}

/** A verification code lasts this long and allows this many tries. */
export const SMS_CODE_TTL_MS = 10 * 60 * 1000;
export const SMS_CODE_MAX_TRIES = 5;
export const smsCodeSchema = z.string().regex(/^[0-9]{6}$/);

export const SMS_STOCK_ALERT_CHOICES = ['on', 'off'] as const;
export type SmsStockAlertChoice = (typeof SMS_STOCK_ALERT_CHOICES)[number];

/**
 * users/{uid}/private/sms: the person's verified number, their consent, and a pending code.
 * **Server-only** (the pending code's hash must never be readable: anyone could try every code
 * offline and verify a number that isn't theirs).
 */
export const smsPhoneDocSchema = z.strictObject({
  phone: canadianPhoneSchema.optional(),
  verifiedAt: timestampSchema.optional(),
  consent: z
    .strictObject({
      version: z.enum(SMS_CONSENT_VERSIONS),
      text: z.string().min(1).max(400),
      at: timestampSchema,
    })
    .optional(),
  pending: z
    .strictObject({
      phone: canadianPhoneSchema,
      codeHash: z.string().regex(/^[0-9a-f]{64}$/),
      expiresAt: timestampSchema,
      tries: z.number().int().min(0).max(SMS_CODE_MAX_TRIES),
    })
    .optional(),
  updatedAt: timestampSchema,
});
export type SmsPhoneDoc = z.infer<typeof smsPhoneDocSchema>;

/**
 * smsOptOuts/{phone}: what the number last said to us (STOP or START), whoever's it is.
 * Server-only. Every send checks it; START records a fresh opt-in. Kept after an account is
 * deleted: keeping the number is what keeps texts from going to it. **(lawyer)**
 */
export const smsOptOutDocSchema = z.strictObject({
  status: z.enum(['opted_out', 'opted_in']),
  /** STOP, START…, or `provider` when Twilio refused a send because the number opted out. */
  keyword: z.string().regex(/^[a-z]{1,20}$/),
  changedAt: timestampSchema,
});
export type SmsOptOutDoc = z.infer<typeof smsOptOutDocSchema>;

/**
 * platformConfig.sms (S1): the sending number. Optional, and with `featureFlags.smsAlerts` not
 * true nothing about texts works at all. `inboundUrl` is the exact address set in Twilio for
 * incoming messages: Twilio signs it, so the webhook checks against it (S3).
 */
export const smsConfigSchema = z.strictObject({
  fromNumber: z.string().regex(/^\+18(00|33|44|55|66|77|88)[2-9][0-9]{6}$/),
  inboundUrl: z
    .url({ protocol: /^https$/ })
    .max(300)
    .optional(),
});
export type SmsConfig = z.infer<typeof smsConfigSchema>;

/** Whether texts are switched on: the flag, and a sending number. */
export function smsAvailable(config: {
  featureFlags?: Record<string, boolean> | undefined;
  sms?: SmsConfig | undefined;
}): boolean {
  return config.featureFlags?.['smsAlerts'] === true && config.sms !== undefined;
}

/**
 * Ultra and Premium (D-202; D-016: plan features are data): `plans/{planId}.features.smsAlerts`.
 * The trial has none.
 */
export function planHasSms(plan: { features: Record<string, boolean> }): boolean {
  return plan.features['smsAlerts'] === true;
}

// The company's texts (D-202) ------------------------------------------------------------------

/** Who gets the company's texts: every manager with a number, or the people a manager chose. */
export const SMS_ALERT_MODES = ['managers', 'chosen'] as const;
export type SmsAlertMode = (typeof SMS_ALERT_MODES)[number];
/** At most this many chosen people. */
export const SMS_RECIPIENTS_MAX = 2;

const recipientsSchema = z
  .array(uidSchema)
  .max(SMS_RECIPIENTS_MAX)
  .refine((uids) => new Set(uids).size === uids.length, { error: 'Someone is chosen twice.' });

/**
 * companies/{cid}.settings.smsAlerts: on or off for the company, and who gets them. Missing means
 * off. Written only by `updateSmsAlertSettings`. Uids only, never a name or a number: every member
 * reads the company document (it's how a chosen person's Home knows).
 */
export const companySmsAlertsSchema = z
  .strictObject({
    enabled: z.boolean(),
    mode: z.enum(SMS_ALERT_MODES),
    /**
     * The chosen people (mode `chosen`); empty for `managers`. Removing a chosen member from the
     * company takes them off, so `chosen` may be left with nobody (then nobody is texted).
     */
    recipients: recipientsSchema,
    updatedAt: timestampSchema,
    updatedBy: uidSchema,
  })
  .refine((s) => s.mode === 'chosen' || s.recipients.length === 0, {
    error: 'Chosen people only with "Chosen people".',
  });
export type CompanySmsAlerts = z.infer<typeof companySmsAlertsSchema>;

/** Whether the company has chosen this person to get its texts (D-202). */
export function isChosenForTexts(settings: CompanySmsAlerts | undefined, uid: string): boolean {
  return (
    settings !== undefined &&
    settings.enabled &&
    settings.mode === 'chosen' &&
    settings.recipients.includes(uid)
  );
}

/**
 * What the manager sees about each person (never the number): getting texts, no number yet, or
 * turned them off (STOP, "No thanks", Off, or the number removed).
 */
export const SMS_PERSON_STATUSES = ['on', 'no_phone', 'off'] as const;
export type SmsPersonStatus = (typeof SMS_PERSON_STATUSES)[number];

/** The person's status from their own records: their number, STOP, and their choice here. */
export function smsPersonStatus(input: {
  hasPhone: boolean;
  optedOut: boolean;
  choice: SmsStockAlertChoice | null;
}): SmsPersonStatus {
  if (input.optedOut || input.choice === 'off') return 'off';
  if (!input.hasPhone) return 'no_phone';
  return input.choice === 'on' ? 'on' : 'no_phone';
}

// Callables (S1) -------------------------------------------------------------------------------

export const getSmsStatusInputSchema = z.strictObject({ companyId: companyIdSchema });
export type GetSmsStatusInput = z.input<typeof getSmsStatusInputSchema>;
/** Everything Settings shows about texts; the number is the caller's own. */
export const getSmsStatusResultSchema = z.strictObject({
  available: z.boolean(),
  onPlan: z.boolean(),
  phone: canadianPhoneSchema.nullable(),
  /** A code is waiting for this number. */
  pendingPhone: canadianPhoneSchema.nullable(),
  optedOut: z.boolean(),
  stockAlerts: z.enum(SMS_STOCK_ALERT_CHOICES),
});
export type GetSmsStatusResult = z.infer<typeof getSmsStatusResultSchema>;

export const startSmsVerificationInputSchema = z.strictObject({
  companyId: companyIdSchema,
  phone: z.string().min(10).max(30),
});
export type StartSmsVerificationInput = z.input<typeof startSmsVerificationInputSchema>;
export const startSmsVerificationResultSchema = z.strictObject({
  phone: canadianPhoneSchema,
  expiresAtMs: z.number().int(),
});

export const confirmSmsVerificationInputSchema = z.strictObject({
  companyId: companyIdSchema,
  code: smsCodeSchema,
  consentVersion: z.enum(SMS_CONSENT_VERSIONS),
});
export type ConfirmSmsVerificationInput = z.input<typeof confirmSmsVerificationInputSchema>;
export const confirmSmsVerificationResultSchema = z.strictObject({
  phone: canadianPhoneSchema,
  stockAlerts: z.literal('on'),
});

export const removeSmsPhoneInputSchema = z.strictObject({ companyId: companyIdSchema });
export type RemoveSmsPhoneInput = z.input<typeof removeSmsPhoneInputSchema>;
export const removeSmsPhoneResultSchema = z.strictObject({ removed: z.boolean() });

// The company's texts (D-202): two callables for Settings → Notifications ----------------------

export const getSmsAlertSettingsInputSchema = z.strictObject({ companyId: companyIdSchema });
export type GetSmsAlertSettingsInput = z.input<typeof getSmsAlertSettingsInputSchema>;
/** One active member as the manager's card shows them: a name, a role, a status, no number. */
export const smsTeamMemberSchema = z.strictObject({
  uid: uidSchema,
  name: z.string().max(80),
  role: z.enum(['manager', 'employee']),
  status: z.enum(SMS_PERSON_STATUSES),
});
export type SmsTeamMember = z.infer<typeof smsTeamMemberSchema>;
export const getSmsAlertSettingsResultSchema = z.strictObject({
  available: z.boolean(),
  onPlan: z.boolean(),
  enabled: z.boolean(),
  mode: z.enum(SMS_ALERT_MODES),
  recipients: z.array(uidSchema).max(SMS_RECIPIENTS_MAX),
  /** The company's active members (at most 100), managers first, then by name. */
  team: z.array(smsTeamMemberSchema).max(100),
});
export type GetSmsAlertSettingsResult = z.infer<typeof getSmsAlertSettingsResultSchema>;

/** The whole choice at once: on or off, the mode, and (for "Chosen people") one or two people. */
export const updateSmsAlertSettingsInputSchema = z
  .strictObject({
    companyId: companyIdSchema,
    enabled: z.boolean(),
    mode: z.enum(SMS_ALERT_MODES),
    recipients: recipientsSchema,
  })
  .refine((s) => (s.mode === 'chosen' ? s.recipients.length >= 1 : s.recipients.length === 0), {
    error: 'Choose one or two people.',
  });
export type UpdateSmsAlertSettingsInput = z.input<typeof updateSmsAlertSettingsInputSchema>;
export const updateSmsAlertSettingsResultSchema = z.strictObject({ changed: z.boolean() });
