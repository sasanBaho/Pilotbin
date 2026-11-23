import { describe, expect, it } from 'vitest';

import {
  RATE_LIMITS,
  RATE_LIMIT_COUNTER_ID_PATTERN,
  rateLimitCounterDocSchema,
  rateLimitCounterId,
  rateLimitSubject,
} from '../entitlement/rate-limits';
import {
  bookingDateAllowed,
  bookingWeekday,
  GTA_CITIES,
  joinWaitlistInputSchema,
  requestBookingInputSchema,
  sendContactMessageInputSchema,
  SITE_CONSENT_TEXTS,
  siteConsentText,
  siteBookingRequestDocSchema,
  siteEmailKey,
} from './site-forms';
import { ts, validDocs } from './test-fixtures';

/** The marketing site's two forms (docs/design/marketing-site.md §4–§5). */
const waitlist = {
  email: 'Sam@Example.com',
  consentVersion: 'waitlist-2026-11-1',
  companyWebsite: '',
  page: 'home',
};
const contact = {
  name: 'Sam Lee',
  email: 'sam@example.com',
  topic: 'Early access',
  message: 'We run a sign shop.\nVinyl is the hard part.',
  consentVersion: 'contact-2026-11-1',
  companyWebsite: '',
  page: 'contact',
};

describe('joinWaitlist input', () => {
  it('accepts an address, an optional answer, the consent version and the honeypot', () => {
    expect(joinWaitlistInputSchema.parse(waitlist).email).toBe('Sam@Example.com');
    expect(
      joinWaitlistInputSchema.safeParse({ ...waitlist, shopAnswer: 'Sign shop; vinyl by the foot' })
        .success,
    ).toBe(true);
  });

  it.each([
    ['no @', { email: 'sam.example.com' }],
    ['no domain dot', { email: 'sam@example' }],
    ['a space', { email: 'sam lee@example.com' }],
    ['too long', { email: `${'a'.repeat(250)}@x.com` }],
    ['a contact consent', { consentVersion: 'contact-2026-11-1' }],
    ['an unknown consent', { consentVersion: 'waitlist-2099-1-1' }],
    ['an answer too long', { shopAnswer: 'x'.repeat(1001) }],
    ['an unknown page', { page: 'Home Page!' }],
    ['an unknown key', { extra: 1 }],
  ])('refuses %s', (_label, change) => {
    expect(joinWaitlistInputSchema.safeParse({ ...waitlist, ...change }).success).toBe(false);
  });

  it('the email key: trimmed, NFKC and lower-cased, so one person is one entry', () => {
    expect(siteEmailKey('  Sam@Example.COM ')).toBe('sam@example.com');
    expect(siteEmailKey('ｓａｍ@example.com')).toBe('sam@example.com');
  });
});

describe('sendContactMessage input', () => {
  it('accepts the form, line breaks and tabs in the message included', () => {
    expect(sendContactMessageInputSchema.safeParse(contact).success).toBe(true);
    expect(
      sendContactMessageInputSchema.safeParse({ ...contact, message: 'One\r\n\tTwo' }).success,
    ).toBe(true);
    expect(
      sendContactMessageInputSchema.safeParse({ ...contact, business: 'Northside Print' }).success,
    ).toBe(true);
  });

  it.each([
    ['no name', { name: '' }],
    ['a name on two lines', { name: 'Sam\nLee' }],
    ['an empty message', { message: '   ' }],
    ['a message too long', { message: 'x'.repeat(2001) }],
    ['an unknown topic', { topic: 'Refunds' }],
    ['a waitlist consent', { consentVersion: 'waitlist-2026-11-1' }],
    ['a control character', { message: 'Hello\u0007' }],
    ['a hidden format character', { name: 'Sam\u200BLee' }],
  ])('refuses %s', (_label, change) => {
    expect(sendContactMessageInputSchema.safeParse({ ...contact, ...change }).success).toBe(false);
  });
});

describe('the consent texts, by version', () => {
  it('each version has its text, and the server looks it up, never trusting the page', () => {
    expect(siteConsentText('waitlist-2026-11-1')).toBe(SITE_CONSENT_TEXTS['waitlist-2026-11-1']);
    expect(siteConsentText('waitlist-2026-11-1')).toMatch(/hello@pilotbin\.com/);
    expect(siteConsentText('contact-2026-11-1')).toMatch(/12 months/);
  });
});

describe('rate limits by IP hash and for the whole project', () => {
  const hash = 'a'.repeat(64);
  it('new subjects: an IP hash and the project, never a raw address', () => {
    expect(RATE_LIMITS.siteFormsPerHourPerIp.subject).toBe('ip');
    expect(RATE_LIMITS.siteFormsPerDayGlobal.subject).toBe('global');
    expect(rateLimitSubject('ip', hash)).toBe(`i:${hash}`);
    expect(rateLimitSubject('global', 'all')).toBe('g:all');
    expect(() => rateLimitSubject('ip', '203.0.113.7')).toThrow();
    expect(() => rateLimitSubject('global', 'other')).toThrow();
  });

  it('their counter IDs and documents are valid', () => {
    const id = rateLimitCounterId('siteFormsPerHourPerIp', `i:${hash}`, 7);
    expect(RATE_LIMIT_COUNTER_ID_PATTERN.test(id)).toBe(true);
    expect(
      RATE_LIMIT_COUNTER_ID_PATTERN.test(rateLimitCounterId('siteFormsPerDayGlobal', 'g:all', 7)),
    ).toBe(true);
    const ts = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };
    expect(
      rateLimitCounterDocSchema.safeParse({
        limit: 'siteFormsPerHourPerIp',
        subject: `i:${hash}`,
        windowStart: ts,
        count: 1,
        expiresAt: ts,
      }).success,
    ).toBe(true);
  });
});

describe('requestBooking input (D-203)', () => {
  const booking = {
    topic: 'learn_more',
    meeting: 'zoom',
    times: [
      { date: '2026-11-24', period: 'morning' },
      { date: '2026-11-25', period: 'late_afternoon' },
    ],
    name: 'Sam Lee',
    email: 'sam@example.com',
    business: 'Northside Print',
    industry: 'signs_printing',
    locations: 'one',
    teamSize: 'one_to_five',
    consentVersion: 'booking-2026-11-1',
    companyWebsite: '',
    page: 'book',
  };

  it('accepts a Zoom call to learn more, and in person with import help, a city and a phone', () => {
    expect(requestBookingInputSchema.safeParse(booking).success).toBe(true);
    expect(
      requestBookingInputSchema.safeParse({
        ...booking,
        topic: 'import_help',
        importMethod: 'spreadsheet',
        itemCount: 'from_500_to_2000',
        meeting: 'in_person',
        city: 'Richmond Hill',
        phone: '+1 (416) 555-0123',
        note: 'Two shops.\nOne in Ajax.',
        times: [...booking.times, { date: '2026-11-28', period: 'afternoon' }],
      }).success,
    ).toBe(true);
  });

  it.each([
    ['one time only', { times: booking.times.slice(0, 1) }],
    [
      'four times',
      {
        times: [
          ...booking.times,
          { date: '2026-11-26', period: 'morning' },
          { date: '2026-11-27', period: 'morning' },
        ],
      },
    ],
    ['the same time twice', { times: [booking.times[0], booking.times[0]] }],
    [
      'a date that does not exist',
      { times: [{ date: '2026-02-30', period: 'morning' }, booking.times[1]] },
    ],
    ['an unknown period', { times: [{ date: '2026-11-24', period: 'evening' }, booking.times[1]] }],
    ['in person without a city', { meeting: 'in_person' }],
    ['a city on a Zoom call', { city: 'Toronto' }],
    ['a city outside the GTA', { meeting: 'in_person', city: 'Ottawa' }],
    ['import help without its questions', { topic: 'import_help' }],
    ['import questions without import help', { importMethod: 'manual', itemCount: 'under_100' }],
    ['no business', { business: ' ' }],
    ['no industry', { industry: undefined }],
    ['an unknown team size', { teamSize: '1000' }],
    ['a phone with letters', { phone: '416-CALL-NOW' }],
    ['a phone too short', { phone: '555-01' }],
    ['a note too long', { note: 'x'.repeat(1001) }],
    ['a contact consent', { consentVersion: 'contact-2026-11-1' }],
    ['an unknown key', { extra: 1 }],
  ])('refuses %s', (_label, change) => {
    expect(requestBookingInputSchema.safeParse({ ...booking, ...change }).success).toBe(false);
  });

  it('every GTA city on the owner’s list, and its consent line says 12 months', () => {
    expect(GTA_CITIES).toHaveLength(18);
    expect(siteConsentText('booking-2026-11-1')).toMatch(/12 months/);
  });
});

describe('a booking request’s status (owner, 2026-11-23)', () => {
  const doc = validDocs['siteBookingRequests/{requestId}'];
  it('is new, or cancelled with the time it was cancelled', () => {
    expect(siteBookingRequestDocSchema.safeParse(doc).success).toBe(true);
    expect(
      siteBookingRequestDocSchema.safeParse({ ...doc, status: 'cancelled', cancelledAt: ts() })
        .success,
    ).toBe(true);
    expect(siteBookingRequestDocSchema.safeParse({ ...doc, status: 'done' }).success).toBe(false);
  });
});

describe('the days a booking may name (Toronto)', () => {
  // 2026-11-22 is a Sunday.
  it.each([
    ['today', '2026-11-22', false],
    ['tomorrow, a Monday', '2026-11-23', true],
    ['a Saturday', '2026-11-28', true],
    ['a Sunday', '2026-11-29', false],
    ['30 days on', '2026-12-22', true],
    ['31 days on', '2026-12-23', false],
    ['yesterday', '2026-11-21', false],
    ['not a day', '2026-13-01', false],
  ])('%s', (_label, key, allowed) => {
    expect(bookingDateAllowed(key, '2026-11-22')).toBe(allowed);
  });

  it('weekdays from the key alone', () => {
    expect(bookingWeekday('2026-11-22')).toBe(0);
    expect(bookingWeekday('2026-11-28')).toBe(6);
  });
});
