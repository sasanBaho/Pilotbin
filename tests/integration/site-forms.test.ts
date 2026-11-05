import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  SITE_CONSENT_TEXTS,
  SITE_CONTACT_RETENTION_MS,
  siteContactMessageDocSchema,
  siteWaitlistDocSchema,
} from '@pilotbin/shared';
import { collection, getDocs, type Firestore } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { call } from '../support/callables';
import { seedConfig, TEST_RATE_LIMITS } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * The marketing site's forms through the real callables (docs/design/marketing-site.md §4):
 * public (no sign-in), strict input, the honeypot, uniform answers, the consent text by version,
 * the limits per IP hash, and the kill switch. App Check is not enforced in the emulator; its
 * limited-use tokens are the wrapper's unit tests and the cloud check's.
 */
let env: RulesTestEnvironment;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
});

afterAll(async () => {
  await env.cleanup();
});

const on = (rateLimits: Partial<typeof TEST_RATE_LIMITS> = {}, siteForms = true) =>
  seedConfig(env, {
    config: {
      featureFlags: { siteForms },
      rateLimits: { ...TEST_RATE_LIMITS, ...rateLimits },
    },
  });

beforeEach(async () => {
  await env.clearFirestore();
  await on();
});

async function docs(path: string) {
  let found: Array<{ id: string; data: Record<string, unknown> }> = [];
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore() as unknown as Firestore;
    const snapshot = await getDocs(collection(db, path));
    found = snapshot.docs.map((d) => ({ id: d.id, data: d.data() }));
  });
  return found;
}

const waitlist = {
  email: 'Sam@Example.com',
  shopAnswer: 'Sign shop; vinyl by the foot',
  consentVersion: 'waitlist-2026-11-1',
  companyWebsite: '',
  page: 'home',
};
const contact = {
  name: 'Sam Lee',
  email: 'sam@example.com',
  topic: 'Pricing',
  message: 'Do you price per company?',
  consentVersion: 'contact-2026-11-1',
  companyWebsite: '',
  page: 'contact',
};
const OK = { status: 200, body: { result: { ok: true } } };

describe('joinWaitlist', () => {
  it('a visitor without an account joins; the entry holds the consent text of its version', async () => {
    expect(await call('joinWaitlist', waitlist)).toEqual(OK);
    const [entry] = await docs('siteWaitlist');
    const doc = siteWaitlistDocSchema.parse(entry?.data);
    expect(doc).toMatchObject({
      email: 'sam@example.com',
      consentText: SITE_CONSENT_TEXTS['waitlist-2026-11-1'],
      submissions: 1,
    });
  });

  it('the same address again: one entry, two submissions, the same answer', async () => {
    expect(await call('joinWaitlist', waitlist)).toEqual(OK);
    expect(await call('joinWaitlist', { ...waitlist, email: ' sam@EXAMPLE.com ' })).toEqual(OK);
    const entries = await docs('siteWaitlist');
    expect(entries).toHaveLength(1);
    expect(entries[0]?.data['submissions']).toBe(2);
  });

  it('a filled honeypot gets the same answer and writes nothing, not even a counter', async () => {
    expect(await call('joinWaitlist', { ...waitlist, companyWebsite: 'spam' })).toEqual(OK);
    expect(await docs('siteWaitlist')).toEqual([]);
    expect(await docs('rateLimits')).toEqual([]);
  });

  it.each([
    ['a malformed email', { email: 'sam@example' }],
    ['an unknown key', { role: 'manager' }],
    ['consent text from the browser', { consentText: 'I agree to nothing' }],
    ['an unknown consent version', { consentVersion: 'waitlist-2099-1-1' }],
  ])('refuses %s with INVALID_INPUT, writing nothing', async (_label, change) => {
    expect(await call('joinWaitlist', { ...waitlist, ...change })).toEqual({
      status: 400,
      body: { error: { status: 'INVALID_ARGUMENT', message: 'INVALID_INPUT' } },
    });
    expect(await docs('siteWaitlist')).toEqual([]);
  });
});

describe('sendContactMessage', () => {
  it('stores the message with status new and a deleteAt 12 months on', async () => {
    expect(await call('sendContactMessage', contact)).toEqual(OK);
    const [message] = await docs('siteContactMessages');
    const doc = siteContactMessageDocSchema.parse(message?.data);
    expect(doc.status).toBe('new');
    expect(doc.consentText).toBe(SITE_CONSENT_TEXTS['contact-2026-11-1']);
    expect(doc.deleteAt.toMillis() - doc.createdAt.toMillis()).toBe(SITE_CONTACT_RETENTION_MS);
  });
});

describe('the switch and the limits', () => {
  it('switched off, both forms answer unavailable and write nothing', async () => {
    await on({}, false);
    const off = {
      status: 503,
      body: { error: { status: 'UNAVAILABLE', message: 'SITE_FORMS_OFF' } },
    };
    expect(await call('joinWaitlist', waitlist)).toEqual(off);
    expect(await call('sendContactMessage', contact)).toEqual(off);
    expect(await docs('siteWaitlist')).toEqual([]);
    expect(await docs('siteContactMessages')).toEqual([]);
  });

  it('one address is limited across both forms; its counter holds a hash, never the address', async () => {
    await on({ siteFormsPerHourPerIp: 2 });
    expect(await call('joinWaitlist', waitlist)).toEqual(OK);
    expect(await call('sendContactMessage', contact)).toEqual(OK);
    const refused = await call('joinWaitlist', { ...waitlist, email: 'lee@example.com' });
    expect(refused.status).toBe(429);
    expect(refused.body.error?.message).toBe('RATE_LIMITED');
    const counters = await docs('rateLimits');
    const ip = counters.find((c) => c.id.startsWith('siteFormsPerHourPerIp:'));
    expect(ip?.id).toMatch(/^siteFormsPerHourPerIp:i:[0-9a-f]{64}:\d+$/);
    expect(JSON.stringify(counters)).not.toMatch(/127\.0\.0\.1|::1/);
  });

  it('the project-wide ceiling refuses once reached', async () => {
    await on({ siteFormsPerDayGlobal: 1 });
    expect(await call('sendContactMessage', contact)).toEqual(OK);
    expect((await call('sendContactMessage', contact)).body.error?.message).toBe('RATE_LIMITED');
  });
});
