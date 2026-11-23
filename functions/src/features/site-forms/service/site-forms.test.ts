import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  fixedClock,
  SITE_BOOKING_RETENTION_MS,
  SITE_CONSENT_TEXTS,
  SITE_CONTACT_RETENTION_MS,
  siteBookingRequestDocSchema,
  siteContactMessageDocSchema,
  siteWaitlistDocSchema,
} from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

/** The marketing site's forms (docs/design/marketing-site.md §4) against the in-memory Firestore. */
const store = vi.hoisted((): FakeStore => ({
  docs: new Map(),
  committed: [],
  attempts: 0,
  reads: [],
  autoId: 0,
}));
vi.mock('../../../core/admin', async () => {
  const kit = await import('../../../core/fake-firestore.testkit');
  return kit.fakeAdmin(store);
});

import { AppError } from '../../../core/errors';
import type { EmailSender, OutgoingEmail, SendResult } from '../../notifications/email-sender';
import { type BookingDeps, requestBooking } from './booking';
import { hashClientIp, joinWaitlist, sendContactMessage, type SiteFormDeps } from './site-forms';

const NOW = new Date('2026-11-04T15:00:00Z');
const SALT = 's'.repeat(40);
const IP = '203.0.113.7';
const deps = (overrides: Partial<SiteFormDeps> = {}): SiteFormDeps => ({
  clock: fixedClock(NOW),
  salt: () => SALT,
  ...overrides,
});
const meta = { requestId: 'req-1', clientIp: IP };

const waitlist = {
  email: 'Sam@Example.com',
  consentVersion: 'waitlist-2026-11-1' as const,
  companyWebsite: '',
  page: 'home',
};
const contact = {
  name: 'Sam Lee',
  email: 'sam@example.com',
  topic: 'Early access' as const,
  message: 'We run a sign shop.',
  consentVersion: 'contact-2026-11-1' as const,
  companyWebsite: '',
  page: 'contact',
};

/** The seeded config (scripts/seed/config.json), with the switch on unless a test says not. */
const SEEDED = (
  JSON.parse(
    readFileSync(new URL('../../../../../scripts/seed/config.json', import.meta.url), 'utf8'),
  ) as Record<string, { rateLimits: Record<string, number> }>
)['platformConfig/global'];

function seedConfig(changes: { flag?: boolean; perIp?: number; global?: number } = {}) {
  const rateLimits = { ...SEEDED?.rateLimits };
  if (changes.perIp === 0) delete rateLimits['siteFormsPerHourPerIp'];
  else if (changes.perIp !== undefined) rateLimits['siteFormsPerHourPerIp'] = changes.perIp;
  if (changes.global === 0) delete rateLimits['siteFormsPerDayGlobal'];
  else if (changes.global !== undefined) rateLimits['siteFormsPerDayGlobal'] = changes.global;
  store.docs.set('platformConfig/global', {
    ...SEEDED,
    featureFlags: { siteForms: changes.flag ?? true },
    rateLimits,
    updatedAt: Timestamp.fromMillis(0),
    updatedBy: 'seed',
  });
}

const waitlistPath = (email: string) =>
  `siteWaitlist/${createHash('sha256').update(email).digest('hex')}`;
const docsUnder = (prefix: string) => [...store.docs.keys()].filter((p) => p.startsWith(prefix));

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return `${error.code}:${String(error.reason)}`;
    throw error;
  }
  return 'ok';
}

beforeEach(() => {
  store.docs.clear();
  store.committed.length = 0;
  store.autoId = 0;
  seedConfig();
});

describe('joinWaitlist', () => {
  it('stores one entry per address, with the consent text of the version the page showed', async () => {
    expect(await joinWaitlist({ ...waitlist, shopAnswer: 'Sign shop' }, meta, deps())).toEqual({
      ok: true,
    });
    const doc = siteWaitlistDocSchema.parse(store.docs.get(waitlistPath('sam@example.com')));
    expect(doc).toMatchObject({
      email: 'sam@example.com',
      shopAnswer: 'Sign shop',
      consentVersion: 'waitlist-2026-11-1',
      consentText: SITE_CONSENT_TEXTS['waitlist-2026-11-1'],
      page: 'home',
      submissions: 1,
    });
    expect(doc.createdAt.toMillis()).toBe(NOW.getTime());
    expect(doc.lastSubmittedAt.toMillis()).toBe(NOW.getTime());
  });

  it('the same address again (any case or spacing) updates the entry and keeps its first time', async () => {
    await joinWaitlist({ ...waitlist, shopAnswer: 'Sign shop' }, meta, deps());
    const later = new Date(NOW.getTime() + 60_000);
    const again = { ...waitlist, email: '  SAM@example.com ', page: 'waitlist' };
    expect(
      await joinWaitlist(
        { ...again, shopAnswer: 'Vinyl' },
        meta,
        deps({ clock: fixedClock(later) }),
      ),
    ).toEqual({ ok: true });
    expect(docsUnder('siteWaitlist/')).toHaveLength(1);
    const doc = siteWaitlistDocSchema.parse(store.docs.get(waitlistPath('sam@example.com')));
    expect(doc.createdAt.toMillis()).toBe(NOW.getTime());
    expect(doc.lastSubmittedAt.toMillis()).toBe(later.getTime());
    expect(doc).toMatchObject({ submissions: 2, shopAnswer: 'Vinyl', page: 'waitlist' });

    // No answer the second time keeps the earlier one.
    await joinWaitlist(waitlist, meta, deps({ clock: fixedClock(later) }));
    expect(store.docs.get(waitlistPath('sam@example.com'))).toMatchObject({
      submissions: 3,
      shopAnswer: 'Vinyl',
    });
  });

  it('a filled honeypot answers the same success and writes or counts nothing', async () => {
    store.committed.length = 0;
    expect(
      await joinWaitlist({ ...waitlist, companyWebsite: 'https://spam.example' }, meta, deps()),
    ).toEqual({ ok: true });
    expect(store.committed).toEqual([]);
    expect(docsUnder('rateLimits/')).toEqual([]);
  });

  it('counts per salted IP hash and for the project; the raw address is stored nowhere', async () => {
    await joinWaitlist(waitlist, meta, deps());
    const hash = createHmac('sha256', SALT).update(IP).digest('hex');
    expect(hashClientIp(IP, SALT)).toBe(hash);
    expect(docsUnder('rateLimits/').sort()).toEqual(
      [
        `rateLimits/siteFormsPerDayGlobal:g:all:${String(Math.floor(NOW.getTime() / 86_400_000))}`,
        `rateLimits/siteFormsPerHourPerIp:i:${hash}:${String(Math.floor(NOW.getTime() / 3_600_000))}`,
      ].sort(),
    );
    expect(JSON.stringify([...store.docs.entries()])).not.toContain(IP);
  });
});

describe('sendContactMessage', () => {
  it('stores the message with its consent text, status new and a deleteAt 12 months on', async () => {
    expect(
      await sendContactMessage({ ...contact, business: 'Northside Print' }, meta, deps()),
    ).toEqual({ ok: true });
    const [path] = docsUnder('siteContactMessages/');
    const doc = siteContactMessageDocSchema.parse(store.docs.get(path ?? ''));
    expect(doc).toMatchObject({
      name: 'Sam Lee',
      email: 'sam@example.com',
      business: 'Northside Print',
      topic: 'Early access',
      message: 'We run a sign shop.',
      consentText: SITE_CONSENT_TEXTS['contact-2026-11-1'],
      page: 'contact',
      status: 'new',
    });
    expect(doc.createdAt.toMillis()).toBe(NOW.getTime());
    expect(doc.deleteAt.toMillis()).toBe(NOW.getTime() + SITE_CONTACT_RETENTION_MS);
  });

  it('two messages from one person are two documents', async () => {
    await sendContactMessage(contact, meta, deps());
    await sendContactMessage(contact, meta, deps());
    expect(docsUnder('siteContactMessages/')).toHaveLength(2);
  });

  it('a filled honeypot answers success and writes nothing', async () => {
    store.committed.length = 0;
    expect(await sendContactMessage({ ...contact, companyWebsite: 'x' }, meta, deps())).toEqual({
      ok: true,
    });
    expect(store.committed).toEqual([]);
  });
});

describe('the limits and the switch, shared by both forms', () => {
  it('the sixth submission from one address in an hour is refused, whichever form', async () => {
    for (let i = 0; i < 3; i += 1) await joinWaitlist(waitlist, meta, deps());
    for (let i = 0; i < 2; i += 1) await sendContactMessage(contact, meta, deps());
    expect(await code(sendContactMessage(contact, meta, deps()))).toBe('RATE_LIMITED:count');
    expect(await code(joinWaitlist(waitlist, meta, deps()))).toBe('RATE_LIMITED:count');
    // Another address is still fine.
    expect(await joinWaitlist(waitlist, { ...meta, clientIp: '198.51.100.2' }, deps())).toEqual({
      ok: true,
    });
  });

  it('the project-wide ceiling refuses every address once reached', async () => {
    seedConfig({ global: 2 });
    await joinWaitlist(waitlist, { ...meta, clientIp: '198.51.100.1' }, deps());
    await joinWaitlist(waitlist, { ...meta, clientIp: '198.51.100.2' }, deps());
    expect(await code(joinWaitlist(waitlist, { ...meta, clientIp: '198.51.100.3' }, deps()))).toBe(
      'RATE_LIMITED:count',
    );
  });

  it('a refused submission writes nothing', async () => {
    seedConfig({ perIp: 1 });
    await joinWaitlist(waitlist, meta, deps());
    const before = store.committed.length;
    await code(joinWaitlist({ ...waitlist, email: 'other@example.com' }, meta, deps()));
    expect(store.committed.length).toBe(before);
    expect(store.docs.has(waitlistPath('other@example.com'))).toBe(false);
  });

  it.each([
    ['the switch off', { flag: false }, 'SITE_FORMS_OFF:site_forms_off'],
    ['the per-IP key missing', { perIp: 0 }, 'INTERNAL:rate_limit_unset'],
    ['the project key missing', { global: 0 }, 'INTERNAL:rate_limit_unset'],
  ])('refuses with %s (fail closed)', async (_label, changes, expected) => {
    seedConfig(changes);
    expect(await code(joinWaitlist(waitlist, meta, deps()))).toBe(expected);
    expect(await code(sendContactMessage(contact, meta, deps()))).toBe(expected);
    expect(docsUnder('siteWaitlist/')).toEqual([]);
    expect(docsUnder('siteContactMessages/')).toEqual([]);
  });

  it('refuses with no switch at all, and with no config', async () => {
    const config = store.docs.get('platformConfig/global') ?? {};
    store.docs.set('platformConfig/global', { ...config, featureFlags: {} });
    expect(await code(joinWaitlist(waitlist, meta, deps()))).toBe('SITE_FORMS_OFF:site_forms_off');
    store.docs.delete('platformConfig/global');
    expect(await code(joinWaitlist(waitlist, meta, deps()))).toBe(
      'INTERNAL:platform_config_unavailable',
    );
  });

  it('refuses without a caller address, and without a salt', async () => {
    expect(await code(joinWaitlist(waitlist, { requestId: 'r' }, deps()))).toBe(
      'INTERNAL:client_ip_missing',
    );
    const noSalt = deps({
      salt: () => {
        throw new AppError('INTERNAL', 'site_ip_salt_missing');
      },
    });
    expect(await code(sendContactMessage(contact, meta, noSalt))).toBe(
      'INTERNAL:site_ip_salt_missing',
    );
  });

  it('a counter window that has passed starts again', async () => {
    seedConfig({ perIp: 1 });
    await joinWaitlist(waitlist, meta, deps());
    const nextHour = new Date(NOW.getTime() + 3_600_000);
    expect(await joinWaitlist(waitlist, meta, deps({ clock: fixedClock(nextHour) }))).toEqual({
      ok: true,
    });
    const counter = store.docs.get(
      `rateLimits/siteFormsPerHourPerIp:i:${hashClientIp(IP, SALT)}:${String(Math.floor(nextHour.getTime() / 3_600_000))}`,
    );
    expect((counter?.['expiresAt'] as Timestamp).toMillis()).toBeGreaterThan(nextHour.getTime());
  });
});

describe('requestBooking (D-203)', () => {
  // NOW is Wednesday 2026-11-04, 10 am in Toronto.
  const booking = {
    topic: 'import_help' as const,
    importMethod: 'spreadsheet' as const,
    itemCount: 'from_100_to_500' as const,
    meeting: 'in_person' as const,
    city: 'Mississauga' as const,
    times: [
      { date: '2026-11-05', period: 'morning' as const },
      { date: '2026-11-07', period: 'late_afternoon' as const },
    ],
    name: 'Sam Lee',
    email: 'Sam@Example.com',
    business: 'Northside Print',
    phone: '416 555 0123',
    industry: 'signs_printing' as const,
    locations: 'two_to_three' as const,
    teamSize: 'six_to_fifteen' as const,
    note: 'Vinyl <b>by the foot</b>.',
    consentVersion: 'booking-2026-11-1' as const,
    companyWebsite: '',
    page: 'book',
  };
  const sent: Array<{ email: OutgoingEmail; key: string }> = [];
  const sender = (result: SendResult = { kind: 'sent', messageId: 'm1' }): EmailSender => ({
    send: (email, key) => {
      sent.push({ email, key });
      return Promise.resolve(result);
    },
  });
  const bookingDeps = (overrides: Partial<BookingDeps> = {}): BookingDeps => ({
    ...deps(),
    sender: () => sender(),
    ...overrides,
  });
  const stored = () => {
    const [path] = docsUnder('siteBookingRequests/');
    return { path: path ?? '', doc: siteBookingRequestDocSchema.parse(store.docs.get(path ?? '')) };
  };

  beforeEach(() => {
    sent.length = 0;
  });

  it('stores the request with its consent text and deleteAt 12 months on, then emails hello@', async () => {
    expect(await requestBooking(booking, meta, bookingDeps())).toEqual({ ok: true });
    const { path, doc } = stored();
    expect(doc).toMatchObject({
      topic: 'import_help',
      importMethod: 'spreadsheet',
      city: 'Mississauga',
      email: 'sam@example.com',
      business: 'Northside Print',
      consentText: SITE_CONSENT_TEXTS['booking-2026-11-1'],
      status: 'new',
      emailStatus: 'sent',
    });
    expect(doc.deleteAt.toMillis()).toBe(NOW.getTime() + SITE_BOOKING_RETENTION_MS);
    const id = path.split('/').pop() ?? '';
    expect(sent).toHaveLength(1);
    expect(sent[0]?.key).toBe(`booking-${id}`);
    expect(sent[0]?.email).toMatchObject({
      to: 'hello@pilotbin.com',
      replyTo: 'sam@example.com',
      subject: 'Booking request: In-person visit with Sam Lee',
    });
    const { text, html } = sent[0]?.email ?? { text: '', html: '' };
    expect(text).toContain('City: Mississauga');
    expect(text).toContain('Time 1: Thu, Nov 5, 2026 · Morning (9 am–12 pm), Toronto time');
    expect(text).toContain('People using the app: 6–15');
    expect(html).toContain('Vinyl &lt;b&gt;by the foot&lt;/b&gt;.');
    expect(html).not.toContain('<b>by');
  });

  it('a Zoom call to learn more stores no city and no import answers', async () => {
    const rest = Object.fromEntries(
      Object.entries(booking).filter(
        ([key]) => !['importMethod', 'itemCount', 'city', 'phone', 'note'].includes(key),
      ),
    ) as Omit<typeof booking, 'importMethod' | 'itemCount' | 'city' | 'phone' | 'note'>;
    await requestBooking({ ...rest, topic: 'learn_more', meeting: 'zoom' }, meta, bookingDeps());
    const { doc } = stored();
    expect(doc).not.toHaveProperty('city');
    expect(doc).not.toHaveProperty('importMethod');
    expect(doc).not.toHaveProperty('phone');
    expect(sent[0]?.email.subject).toBe('Booking request: Zoom call with Sam Lee');
  });

  it.each([
    ['today', '2026-11-04'],
    ['a Sunday', '2026-11-08'],
    ['31 days on', '2026-12-05'],
  ])('refuses %s, writing and sending nothing', async (_label, date) => {
    const times = [
      booking.times[0] ?? { date, period: 'morning' as const },
      { date, period: 'morning' as const },
    ];
    expect(await code(requestBooking({ ...booking, times }, meta, bookingDeps()))).toBe(
      'INVALID_INPUT:booking_date_out_of_range',
    );
    expect(docsUnder('siteBookingRequests/')).toEqual([]);
    expect(docsUnder('rateLimits/')).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('when the email fails, the request is kept as failed and the answer is the same', async () => {
    expect(
      await requestBooking(booking, meta, bookingDeps({ sender: () => sender({ kind: 'retry' }) })),
    ).toEqual({ ok: true });
    expect(stored().doc.emailStatus).toBe('failed');
    expect(
      await requestBooking(
        booking,
        meta,
        bookingDeps({
          sender: () => {
            throw new AppError('INTERNAL', 'resend_key_missing');
          },
        }),
      ),
    ).toEqual({ ok: true });
    expect(docsUnder('siteBookingRequests/')).toHaveLength(2);
  });

  it('a filled honeypot answers success, writes and sends nothing', async () => {
    store.committed.length = 0;
    expect(await requestBooking({ ...booking, companyWebsite: 'x' }, meta, bookingDeps())).toEqual({
      ok: true,
    });
    expect(store.committed).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('shares the limits and the switch with the other two forms', async () => {
    seedConfig({ perIp: 1 });
    await sendContactMessage(contact, meta, deps());
    expect(await code(requestBooking(booking, meta, bookingDeps()))).toMatch(/^RATE_LIMITED/);
    seedConfig({ flag: false });
    expect(await code(requestBooking(booking, meta, bookingDeps()))).toBe(
      'SITE_FORMS_OFF:site_forms_off',
    );
    expect(docsUnder('siteBookingRequests/')).toEqual([]);
    expect(sent).toEqual([]);
  });
});
