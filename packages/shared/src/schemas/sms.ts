import { z } from 'zod';

import { timestampSchema } from './common';
import { companyIdSchema } from './ids';

/**
 * Low-stock text messages (D-180 §12, slices S1–S4): Premium only, behind
 * `featureFlags.smsAlerts` (off), through Twilio with a verified toll-free number. Texts carry a
 * link only, never an item's name. Server-written: no client reads or writes any of it.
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
} as const;
export type SmsConsentVersion = keyof typeof SMS_CONSENT_TEXTS;
export const SMS_CONSENT_VERSIONS = Object.keys(SMS_CONSENT_TEXTS) as [
  SmsConsentVersion,
  ...SmsConsentVersion[],
];
/** The wording the app shows now. */
export const SMS_CONSENT_VERSION: SmsConsentVersion = 'sms-2026-11-10';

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

/** Premium only (D-016: plan features are data): `plans/{planId}.features.smsAlerts`. */
export function planHasSms(plan: { features: Record<string, boolean> }): boolean {
  return plan.features['smsAlerts'] === true;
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
