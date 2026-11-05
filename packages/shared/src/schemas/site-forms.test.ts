import { describe, expect, it } from 'vitest';

import {
  RATE_LIMITS,
  RATE_LIMIT_COUNTER_ID_PATTERN,
  rateLimitCounterDocSchema,
  rateLimitCounterId,
  rateLimitSubject,
} from '../entitlement/rate-limits';
import {
  joinWaitlistInputSchema,
  sendContactMessageInputSchema,
  SITE_CONSENT_TEXTS,
  siteConsentText,
  siteEmailKey,
} from './site-forms';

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
