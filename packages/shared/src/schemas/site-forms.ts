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
  'booking-2026-11-1':
    'We use what you send only to arrange the meeting with you, and keep it for 12 months. It’s stored in Canada.',
} as const;
export type SiteConsentVersion = keyof typeof SITE_CONSENT_TEXTS;

export const WAITLIST_CONSENT_VERSIONS = [
  'waitlist-2026-11-1',
] as const satisfies readonly SiteConsentVersion[];
export const CONTACT_CONSENT_VERSIONS = [
  'contact-2026-11-1',
] as const satisfies readonly SiteConsentVersion[];
export const BOOKING_CONSENT_VERSIONS = [
  'booking-2026-11-1',
] as const satisfies readonly SiteConsentVersion[];
/** The versions the current page sends. */
export const CURRENT_WAITLIST_CONSENT: SiteConsentVersion = 'waitlist-2026-11-1';
export const CURRENT_CONTACT_CONSENT: SiteConsentVersion = 'contact-2026-11-1';
export const CURRENT_BOOKING_CONSENT: SiteConsentVersion = 'booking-2026-11-1';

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

/*
 * The Book page (D-203): a free Zoom call or an in-person visit in the GTA, to learn about Pilotbin
 * or get help importing the inventory. A request, not a booking: the person gives two or three
 * preferred times and we confirm one by email. Each list below is value → the words the page and
 * the email to hello@ show; the page's options are checked against them (apps/site page test).
 */

export const SITE_BOOKING_TOPICS = {
  learn_more: 'Learn more about Pilotbin',
  import_help: 'Help importing my inventory',
} as const;
export const SITE_BOOKING_MEETINGS = {
  zoom: 'Zoom call (30 minutes)',
  in_person: 'In person, GTA only (about 1 hour)',
} as const;
export const SITE_IMPORT_METHODS = {
  manual: 'Manually',
  spreadsheet: 'From a spreadsheet',
} as const;
export const SITE_ITEM_COUNTS = {
  under_100: 'Under 100',
  from_100_to_500: '100–500',
  from_500_to_2000: '500–2,000',
  over_2000: 'Over 2,000',
} as const;
export const SITE_INDUSTRIES = {
  signs_printing: 'Signs and printing',
  dental_medical: 'Dental or medical clinic',
  restaurant_food: 'Restaurant or food',
  retail: 'Retail store',
  manufacturing: 'Manufacturing or fabrication',
  construction_trades: 'Construction or trades',
  auto_repair: 'Auto repair',
  salon_spa: 'Salon or spa',
  other: 'Something else',
} as const;
export const SITE_LOCATION_COUNTS = {
  one: '1',
  two_to_three: '2–3',
  four_to_ten: '4–10',
  over_ten: 'More than 10',
} as const;
/** How many people will use the app, the person's estimate. */
export const SITE_TEAM_SIZES = {
  one_to_five: '1–5',
  six_to_fifteen: '6–15',
  sixteen_to_fifty: '16–50',
  over_fifty: 'More than 50',
} as const;
/** The parts of the day a meeting can start, Toronto time (Monday to Saturday, 9 am to 6 pm). */
export const SITE_BOOKING_PERIODS = {
  morning: 'Morning (9 am–12 pm)',
  afternoon: 'Afternoon (12–3 pm)',
  late_afternoon: 'Late afternoon (3–6 pm)',
} as const;
/** In-person visits: the Greater Toronto Area's cities and towns (owner, 2026-11-22). */
export const GTA_CITIES = [
  'Toronto',
  'Mississauga',
  'Brampton',
  'Vaughan',
  'Markham',
  'Richmond Hill',
  'Oakville',
  'Burlington',
  'Milton',
  'Pickering',
  'Ajax',
  'Whitby',
  'Oshawa',
  'Newmarket',
  'Aurora',
  'Caledon',
  'Halton Hills',
  'Georgina',
] as const;

export const BOOKING_TIME_ZONE = 'America/Toronto';
/** The latest day that can be asked for, counted from today in Toronto. */
export const BOOKING_DAYS_AHEAD = 30;
export const BOOKING_TIMES_MIN = 2;
export const BOOKING_TIMES_MAX = 3;
export const SITE_BOOKING_NOTE_MAX = 1_000;
/** Booking requests are kept 12 months, as contact messages, then removed by a TTL policy. */
export const SITE_BOOKING_RETENTION_MS = SITE_CONTACT_RETENTION_MS;

const keysOf = <T extends Record<string, string>>(o: T) =>
  Object.keys(o) as [keyof T & string, ...(keyof T & string)[]];

const DAY_KEY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/u;
/** A phone number as people type it: digits, spaces, + ( ) . -, with 7 to 15 digits. */
const PHONE = /^\+?[\d\s().-]{7,25}$/u;

function dayKeyUtc(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1));
}

function realDay(key: string): boolean {
  if (!DAY_KEY.test(key)) return false;
  const date = dayKeyUtc(key);
  return date.toISOString().slice(0, 10) === key;
}

/** 0 is Sunday … 6 Saturday, for a "YYYY-MM-DD" key. */
export function bookingWeekday(key: string): number {
  return dayKeyUtc(key).getUTCDay();
}

/**
 * The days a request may name, given today's Toronto date: tomorrow to 30 days on, never a
 * Sunday. Day keys compare as strings. The page offers the same range (apps/site checks it).
 */
export function bookingDateAllowed(key: string, todayKey: string): boolean {
  if (!realDay(key) || !realDay(todayKey)) return false;
  const day = dayKeyUtc(key).getTime();
  const today = dayKeyUtc(todayKey).getTime();
  const ahead = Math.round((day - today) / 86_400_000);
  return ahead >= 1 && ahead <= BOOKING_DAYS_AHEAD && bookingWeekday(key) !== 0;
}

const bookingTimeSchema = z.strictObject({
  date: z.string().refine(realDay, { error: 'Not a date.' }),
  period: z.enum(keysOf(SITE_BOOKING_PERIODS)),
});
export type SiteBookingTime = z.infer<typeof bookingTimeSchema>;

const oneLine = (max: number) => text(max).pipe(z.string().regex(ONE_LINE));

const bookingFields = {
  topic: z.enum(keysOf(SITE_BOOKING_TOPICS)),
  importMethod: z.enum(keysOf(SITE_IMPORT_METHODS)).optional(),
  itemCount: z.enum(keysOf(SITE_ITEM_COUNTS)).optional(),
  meeting: z.enum(keysOf(SITE_BOOKING_MEETINGS)),
  city: z.enum(GTA_CITIES).optional(),
  times: z.array(bookingTimeSchema).min(BOOKING_TIMES_MIN).max(BOOKING_TIMES_MAX),
  name: oneLine(100).pipe(z.string().min(1)),
  email: emailSchema,
  business: oneLine(120).pipe(z.string().min(1)),
  phone: oneLine(25)
    .refine((v) => PHONE.test(v) && (v.match(/\d/gu) ?? []).length <= 15, {
      error: 'That phone number looks incomplete.',
    })
    .refine((v) => (v.match(/\d/gu) ?? []).length >= 7, {
      error: 'That phone number looks incomplete.',
    })
    .optional(),
  industry: z.enum(keysOf(SITE_INDUSTRIES)),
  locations: z.enum(keysOf(SITE_LOCATION_COUNTS)),
  teamSize: z.enum(keysOf(SITE_TEAM_SIZES)),
  note: text(SITE_BOOKING_NOTE_MAX).optional(),
};

/** The import questions only with import help, the city only in person, and no time twice. */
function bookingShapeProblems(
  value: {
    topic: string;
    importMethod?: string | undefined;
    itemCount?: string | undefined;
    meeting: string;
    city?: string | undefined;
    times: readonly SiteBookingTime[];
  },
  issue: (message: string, path: string) => void,
) {
  const importing = value.topic === 'import_help';
  if (importing !== (value.importMethod !== undefined)) issue('Import method.', 'importMethod');
  if (importing !== (value.itemCount !== undefined)) issue('Item count.', 'itemCount');
  if ((value.meeting === 'in_person') !== (value.city !== undefined)) issue('City.', 'city');
  const seen = new Set(value.times.map((t) => `${t.date}/${t.period}`));
  if (seen.size !== value.times.length) issue('The same time twice.', 'times');
}

export const requestBookingInputSchema = z
  .strictObject({
    ...bookingFields,
    consentVersion: z.enum(BOOKING_CONSENT_VERSIONS),
    companyWebsite: honeypotSchema,
    page: pageSchema,
  })
  .superRefine((value, ctx) => {
    bookingShapeProblems(value, (message, path) => {
      ctx.addIssue({ code: 'custom', message, path: [path] });
    });
  });
export type RequestBookingInput = z.input<typeof requestBookingInputSchema>;

/**
 * siteBookingRequests/{auto ID}: server-only; removed 12 months on (`deleteAt`, a TTL policy).
 * `emailStatus` is the email to hello@: `pending` until it is tried, then `sent` or `failed`.
 */
export const siteBookingRequestDocSchema = z
  .strictObject({
    topic: bookingFields.topic,
    importMethod: bookingFields.importMethod,
    itemCount: bookingFields.itemCount,
    meeting: bookingFields.meeting,
    city: bookingFields.city,
    times: z.array(bookingTimeSchema).min(BOOKING_TIMES_MIN).max(BOOKING_TIMES_MAX),
    name: z.string().min(1).max(100),
    email: z.string().max(SITE_EMAIL_MAX),
    business: z.string().min(1).max(120),
    phone: z.string().max(25).optional(),
    industry: bookingFields.industry,
    locations: bookingFields.locations,
    teamSize: bookingFields.teamSize,
    note: z.string().max(SITE_BOOKING_NOTE_MAX).optional(),
    consentVersion: z.enum(BOOKING_CONSENT_VERSIONS),
    consentText: z.string().max(1_000),
    page: pageSchema,
    /** `cancelled` (owner, 2026-11-23): set by the operator tool when the person cancels by email. */
    status: z.enum(['new', 'cancelled']),
    cancelledAt: timestampSchema.optional(),
    emailStatus: z.enum(['pending', 'sent', 'failed']),
    createdAt: timestampSchema,
    deleteAt: timestampSchema,
  })
  .superRefine((value, ctx) => {
    bookingShapeProblems(value, (message, path) => {
      ctx.addIssue({ code: 'custom', message, path: [path] });
    });
  });
export type SiteBookingRequestDoc = z.infer<typeof siteBookingRequestDocSchema>;
