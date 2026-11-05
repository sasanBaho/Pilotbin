import { z } from 'zod';

import { timestampSchema } from './common';

/**
 * The marketing site's two forms (docs/design/marketing-site.md §4–§5): the waitlist and the
 * contact form, sent to `joinWaitlist` and `sendContactMessage`. Inputs are strict; the page sends
 * a consent **version**, and the server stores the text that version showed, never text from the
 * browser.
 */

/** Each consent line by version. A new wording is a new version; old ones stay for the records. */
export const SITE_CONSENT_TEXTS = {
  'waitlist-2026-11-1':
    'By joining, you agree that Pilotbin may email you about early access and the launch. We store your email and your answer in Canada and never sell them. To unsubscribe or have them deleted, email hello@pilotbin.com.',
  'contact-2026-11-1':
    'We use what you send only to reply to you, and keep it for 12 months. It’s stored in Canada.',
} as const;
export type SiteConsentVersion = keyof typeof SITE_CONSENT_TEXTS;

export const WAITLIST_CONSENT_VERSIONS = [
  'waitlist-2026-11-1',
] as const satisfies readonly SiteConsentVersion[];
export const CONTACT_CONSENT_VERSIONS = [
  'contact-2026-11-1',
] as const satisfies readonly SiteConsentVersion[];
/** The versions the current page sends. */
export const CURRENT_WAITLIST_CONSENT: SiteConsentVersion = 'waitlist-2026-11-1';
export const CURRENT_CONTACT_CONSENT: SiteConsentVersion = 'contact-2026-11-1';

export function siteConsentText(version: SiteConsentVersion): string {
  return SITE_CONSENT_TEXTS[version];
}

export const SITE_CONTACT_TOPICS = [
  'Early access',
  'Features',
  'Pricing',
  'Partnerships',
  'Something else',
] as const;

export const SITE_EMAIL_MAX = 254;
export const SITE_SHOP_ANSWER_MAX = 1_000;
export const SITE_MESSAGE_MAX = 2_000;
/** Contact messages are kept 12 months (the owner, 2026-11-04), then removed by a TTL policy. */
export const SITE_CONTACT_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;

// Control and format characters other than line breaks and tabs (as inventory.ts): never stored.
const CONTROL = /(?![\n\r\t])[\p{Cc}\p{Cf}]/u;
const ONE_LINE = /^[^\r\n]*$/u;

/** NFKC, trimmed; refuses control characters. */
const text = (max: number) =>
  z
    .string()
    .transform((value) => value.normalize('NFKC').trim())
    .pipe(z.string().max(max))
    .refine((value) => !CONTROL.test(value), { error: 'Control characters are not allowed.' });

/** The same address however it was typed: NFKC, trimmed, lower-cased (the waitlist entry's key). */
export function siteEmailKey(email: string): string {
  return email.normalize('NFKC').trim().toLowerCase();
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u;
const emailSchema = text(SITE_EMAIL_MAX).refine((value) => EMAIL.test(value), {
  error: 'That email address looks incomplete.',
});

/** The view the form was on (`home`, `waitlist`, …): letters and hyphens only. */
const pageSchema = z.string().regex(/^[a-z][a-z-]{0,39}$/);
/** The honeypot: people leave it empty; a value means a bot, answered as a success. */
const honeypotSchema = z.string().max(200);

export const joinWaitlistInputSchema = z.strictObject({
  email: emailSchema,
  shopAnswer: text(SITE_SHOP_ANSWER_MAX).optional(),
  consentVersion: z.enum(WAITLIST_CONSENT_VERSIONS),
  companyWebsite: honeypotSchema,
  page: pageSchema,
});
export type JoinWaitlistInput = z.input<typeof joinWaitlistInputSchema>;

export const sendContactMessageInputSchema = z.strictObject({
  name: text(100).pipe(z.string().min(1).regex(ONE_LINE)),
  email: emailSchema,
  business: text(120).pipe(z.string().regex(ONE_LINE)).optional(),
  topic: z.enum(SITE_CONTACT_TOPICS),
  message: text(SITE_MESSAGE_MAX).pipe(z.string().min(1)),
  consentVersion: z.enum(CONTACT_CONSENT_VERSIONS),
  companyWebsite: honeypotSchema,
  page: pageSchema,
});
export type SendContactMessageInput = z.input<typeof sendContactMessageInputSchema>;

/** Both forms answer the same success, new or repeated, so nobody can probe the list. */
export const siteFormResultSchema = z.strictObject({ ok: z.literal(true) });
export type SiteFormResult = z.infer<typeof siteFormResultSchema>;

/** siteWaitlist/{sha256 of the email key}: server-only; no client reads or writes. */
export const siteWaitlistDocSchema = z.strictObject({
  email: z.string().max(SITE_EMAIL_MAX),
  shopAnswer: z.string().max(SITE_SHOP_ANSWER_MAX).optional(),
  consentVersion: z.enum(WAITLIST_CONSENT_VERSIONS),
  consentText: z.string().max(1_000),
  page: pageSchema,
  createdAt: timestampSchema,
  lastSubmittedAt: timestampSchema,
  submissions: z.number().int().min(1),
});
export type SiteWaitlistDoc = z.infer<typeof siteWaitlistDocSchema>;

/** siteContactMessages/{auto ID}: server-only; removed 12 months on (`deleteAt`, a TTL policy). */
export const siteContactMessageDocSchema = z.strictObject({
  name: z.string().max(100),
  email: z.string().max(SITE_EMAIL_MAX),
  business: z.string().max(120).optional(),
  topic: z.enum(SITE_CONTACT_TOPICS),
  message: z.string().max(SITE_MESSAGE_MAX),
  consentVersion: z.enum(CONTACT_CONSENT_VERSIONS),
  consentText: z.string().max(1_000),
  page: pageSchema,
  status: z.literal('new'),
  createdAt: timestampSchema,
  deleteAt: timestampSchema,
});
export type SiteContactMessageDoc = z.infer<typeof siteContactMessageDocSchema>;
