import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, getDocs, type Firestore } from 'firebase/firestore';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';
import { guardNetwork, launchChrome } from './support/browser';
import { axeViolations, pageWidths, reviewShot } from './support/journey';
import { serveStaticSite, SITE_DIST } from './support/static-site';

/**
 * E2E journey 25: the marketing site (docs/design/marketing-site.md §2, §4, §5), its local build
 * served with the headers of firebase.site.json (its CSP, the Functions emulator added to
 * connect-src). Every view at 390 and 1280 px, light and dark: axe, no sideways scroll, no CSP
 * violation, no request off this machine (the fonts are self-hosted). Then both forms against the
 * emulators: success, a refused address, the honeypot, and the switch off. And the Book page
 * (D-203): an in-person visit with import help, stored, on a phone.
 */
const VIEWS = [
  'home',
  'features',
  'pricing',
  'use-cases',
  'faq',
  'contact',
  'book',
  'about',
  'waitlist',
  'compare-spreadsheets',
  'privacy',
  'terms',
];
const WIDTH = { phone: '390', desktop: '1280' } as const;
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false },
} as const;

/** The site's production headers, with only the Functions emulator added to connect-src. */
function siteHeaders(): Record<string, string> {
  const config = JSON.parse(readRepoFile('firebase.site.json')) as {
    hosting: { headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }> };
  };
  const all = config.hosting.headers.find((h) => h.source === '**')?.headers ?? [];
  const functions = `http://${emulators.functions.host}:${String(emulators.functions.port)}`;
  return Object.fromEntries(
    all
      .filter((h) => h.key !== 'Strict-Transport-Security')
      .map((h) => [
        h.key,
        h.key === 'Content-Security-Policy'
          ? h.value.replace('connect-src ', `connect-src ${functions} `)
          : h.value,
      ]),
  );
}

let env: RulesTestEnvironment;
let site: { url: string; close: () => Promise<void> };
let browser: Browser;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  site = await serveStaticSite(SITE_DIST, siteHeaders());
  browser = await launchChrome();
});

afterAll(async () => {
  await browser.close();
  await site.close();
  await env.cleanup();
});

// A server's answer: the first send loads Firebase and starts the function cold, longer than
// expect.poll's 1 s default on a CI runner. The page's own refusals need no wait.
const ANSWER = { timeout: 15_000 };

const formsOn = (siteForms: boolean) =>
  seedConfig(env, { config: { featureFlags: { siteForms } } });

async function stored(path: string): Promise<Array<Record<string, unknown>>> {
  let found: Array<Record<string, unknown>> = [];
  await env.withSecurityRulesDisabled(async (ctx) => {
    const snapshot = await getDocs(collection(ctx.firestore() as unknown as Firestore, path));
    found = snapshot.docs.map((d) => d.data());
  });
  return found;
}

interface Opened {
  page: Page;
  context: BrowserContext;
  blocked: string[];
  violations: string[];
}

async function open(
  device: keyof typeof DEVICES,
  colorScheme: 'light' | 'dark',
  bypassCSP = false,
): Promise<Opened> {
  const context = await browser.newContext({ ...DEVICES[device], colorScheme, bypassCSP });
  const blocked = await guardNetwork(context);
  const page = await context.newPage();
  const violations: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) violations.push(message.text());
  });
  return { page, context, blocked, violations };
}

/** A computed style of the first element `locator` finds (the test tsconfig has no DOM types). */
function computed(locator: ReturnType<Page['locator']>, property: string): Promise<string> {
  return locator.evaluate(
    (el, prop) =>
      (
        globalThis as unknown as {
          getComputedStyle: (e: unknown) => Record<string, string>;
        }
      ).getComputedStyle(el)[prop] ?? '',
    property,
  );
}

async function show(page: Page, view: string) {
  await page.goto(`${site.url}/#${view}`);
  await page.locator(`.view[data-view="${view}"]:not([hidden])`).waitFor();
  await page.evaluate(
    () =>
      (globalThis as unknown as { document: { fonts: { ready: Promise<unknown> } } }).document.fonts
        .ready,
  );
}

describe.each([
  ['phone', 'light'],
  ['phone', 'dark'],
  ['desktop', 'light'],
  ['desktop', 'dark'],
] as const)('journey 25 (marketing site) at %s, %s', (device, scheme) => {
  it('under the site’s CSP, every view loads with no violation and nothing off this machine', async () => {
    const { page, context, blocked, violations } = await open(device, scheme);
    try {
      for (const view of VIEWS) {
        await show(page, view);
        expect(await page.title(), view).toMatch(/Pilotbin/);
      }
      expect(violations).toEqual([]);
      expect(blocked).toEqual([]);
    } finally {
      await context.close();
    }
  });

  // axe is injected as a script, which the CSP refuses: this pass bypasses it.
  it('every view passes axe and fits the width', async () => {
    const { page, context, blocked } = await open(device, scheme, true);
    try {
      for (const view of VIEWS) {
        await show(page, view);
        expect(await axeViolations(page), view).toEqual([]);
        const [scroll, client] = await pageWidths(page);
        expect(scroll, view).toBeLessThanOrEqual(client);
        await reviewShot(page, `site-${view}-${WIDTH[device]}-${scheme}`);
      }
      // The FAQ with every answer open, for review (axe again, open).
      await show(page, 'faq');
      await page.locator('.view:not([hidden]) details').evaluateAll((all) => {
        for (const d of all) (d as unknown as { open: boolean }).open = true;
      });
      expect(await axeViolations(page), 'faq open').toEqual([]);
      await reviewShot(page, `site-faq-open-${WIDTH[device]}-${scheme}`);
      expect(blocked).toEqual([]);
    } finally {
      await context.close();
    }
  });
});

describe('journey 25: the comparison tables on a phone (≤ 640 px)', () => {
  it('the spreadsheet comparison stacks; Compare plans keeps its feature column and an edge cue', async () => {
    const { page, context } = await open('phone', 'light');
    try {
      await show(page, 'compare-spreadsheets');
      const row = page.locator('.view:not([hidden]) table.vs tbody tr').first();
      expect(await computed(row, 'display')).toBe('block');
      const cells = page.locator('.view:not([hidden]) table.vs tbody tr:first-child td');
      for (const i of [0, 1, 2]) expect(await cells.nth(i).isVisible()).toBe(true);
      const [scroll, client] = await pageWidths(page);
      expect(scroll).toBeLessThanOrEqual(client);

      await show(page, 'pricing');
      const wrap = page.locator('.view:not([hidden]) .plans-table');
      const first = wrap.locator('tbody tr:first-child td:first-child');
      expect(await computed(first, 'position')).toBe('sticky');
      expect(await computed(wrap, 'backgroundImage')).toMatch(/linear-gradient/);
      const left = async () => (await first.boundingBox())?.x ?? -1;
      const before = await left();
      await wrap.evaluate((el) => {
        (el as unknown as { scrollLeft: number }).scrollLeft = 400;
      });
      expect(await left()).toBe(before);
      await wrap.evaluate((el) => {
        (el as unknown as { scrollLeft: number }).scrollLeft = 0;
      });
      await wrap.scrollIntoViewIfNeeded();
      await reviewShot(page, 'site-pricing-table-390-light');
    } finally {
      await context.close();
    }
  });
});

describe.each([
  ['phone', 'light'],
  ['phone', 'dark'],
  ['desktop', 'light'],
  ['desktop', 'dark'],
] as const)('journey 25: sent and error states at %s, %s (for review)', (device, scheme) => {
  beforeEach(async () => {
    await env.clearFirestore();
    await formsOn(true);
  });

  it('waitlist and contact: refused, then sent', async () => {
    const { page, context } = await open(device, scheme);
    try {
      const msg = (form: ReturnType<Page['locator']>) => form.locator('.form-msg');
      await show(page, 'waitlist');
      const waitlist = page.locator('.view:not([hidden]) form[data-form="waitlist"]').first();
      await waitlist.getByLabel('Work email').fill('sam@example');
      await waitlist.getByRole('button').click();
      await expect.poll(() => msg(waitlist).textContent()).toMatch(/looks incomplete/);
      await reviewShot(page, `site-waitlist-error-${WIDTH[device]}-${scheme}`);
      await waitlist.getByLabel('Work email').fill(`sam-${device}-${scheme}@example.com`);
      await waitlist.getByRole('button').click();
      await expect.poll(() => msg(waitlist).textContent(), ANSWER).toMatch(/You’re on the list/);
      expect(await waitlist.getByRole('button').isDisabled()).toBe(true);
      await reviewShot(page, `site-waitlist-sent-${WIDTH[device]}-${scheme}`);

      await show(page, 'contact');
      const contact = page.locator('form[data-form="contact"]');
      await contact.getByLabel('Email').fill('sam@example.com');
      await contact.getByRole('button', { name: 'Send message' }).click();
      await expect.poll(() => msg(contact).textContent()).toMatch(/doesn’t look complete/);
      await reviewShot(page, `site-contact-error-${WIDTH[device]}-${scheme}`);
      await contact.getByLabel('Your name').fill('Sam Lee');
      await contact.getByLabel('Message').fill('Do you price per company?');
      await contact.getByRole('button', { name: 'Send message' }).click();
      await expect.poll(() => msg(contact).textContent(), ANSWER).toMatch(/Your message is in/);
      await reviewShot(page, `site-contact-sent-${WIDTH[device]}-${scheme}`);

      await formsOn(false);
      await page.reload();
      await show(page, 'waitlist');
      const off = page.locator('.view:not([hidden]) form[data-form="waitlist"]').first();
      await off.getByLabel('Work email').fill('sam@example.com');
      await off.getByRole('button').click();
      await expect.poll(() => msg(off).textContent(), ANSWER).toMatch(/We couldn’t send that/);
      await reviewShot(page, `site-waitlist-off-${WIDTH[device]}-${scheme}`);
    } finally {
      await context.close();
    }
  });
});

describe('journey 25: the forms against the emulators', () => {
  beforeEach(async () => {
    await env.clearFirestore();
    await formsOn(true);
  });

  it('the hero’s waitlist form: a refused address, then a success with the answer stored', async () => {
    const { page, context, blocked } = await open('phone', 'light');
    try {
      await show(page, 'home');
      const form = page.locator('.view:not([hidden]) form[data-form="waitlist"]').first();
      await form.getByLabel('Work email').fill('sam@example');
      await form.getByRole('button').click();
      await expect
        .poll(() => form.locator('.form-msg').textContent())
        .toBe('That email address looks incomplete. Check it and try again.');
      await form.getByLabel('Work email').fill('sam@example.com');
      // D-176: the optional question sits in a collapsed "Add a note (optional)"; open it first.
      await form.getByText('Add a note (optional)').click();
      await form.getByLabel(/What kind of business/).fill('Sign shop; vinyl by the foot');
      await form.getByRole('button').click();
      await expect
        .poll(() => form.locator('.form-msg').textContent(), ANSWER)
        .toBe('You’re on the list. We’ll email you when your early access is ready.');
      const [entry] = await stored('siteWaitlist');
      expect(entry).toMatchObject({
        email: 'sam@example.com',
        shopAnswer: 'Sign shop; vinyl by the foot',
        consentVersion: 'waitlist-2026-11-1',
        page: 'home',
      });
      expect(blocked).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('the contact form sends a message; the honeypot answers the same and stores nothing', async () => {
    const { page, context, blocked } = await open('desktop', 'light');
    try {
      await show(page, 'contact');
      const form = page.locator('form[data-form="contact"]');
      await form.getByLabel('Your name').fill('Sam Lee');
      await form.getByLabel('Email').fill('sam@example.com');
      await form.getByLabel('Topic').selectOption('Pricing');
      await form.getByLabel('Message').fill('Do you price per company?');
      await form.getByRole('button', { name: 'Send message' }).click();
      const thanks = 'Thanks. Your message is in, and we reply within one business day.';
      await expect.poll(() => form.locator('.form-msg').textContent(), ANSWER).toBe(thanks);
      expect(await stored('siteContactMessages')).toEqual([
        expect.objectContaining({ topic: 'Pricing', status: 'new', page: 'contact' }),
      ]);
      // Sent: the button stays disabled, so the same form isn't sent twice.
      expect(await form.getByRole('button', { name: 'Send message' }).isDisabled()).toBe(true);

      // A bot fills the hidden field (a fresh page): the same answer, and nothing more is stored.
      await page.reload();
      await show(page, 'contact');
      await form.getByLabel('Your name').fill('Bot');
      await form.getByLabel('Email').fill('bot@example.com');
      await form.getByLabel('Message').fill('Buy now');
      await form.locator('.hp input').evaluate((el) => {
        (el as unknown as { value: string }).value = 'https://spam.example';
      });
      await form.locator('.form-msg').evaluate((el) => {
        (el as unknown as { textContent: string }).textContent = '';
      });
      await form.getByRole('button', { name: 'Send message' }).click();
      await expect.poll(() => form.locator('.form-msg').textContent(), ANSWER).toBe(thanks);
      expect(await stored('siteContactMessages')).toHaveLength(1);
      expect(blocked).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('the Book page asks for an in-person visit with import help; it is stored', async () => {
    // The next two days a booking may name (tomorrow on, never a Sunday), in Toronto.
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(
      new Date(),
    );
    const days: string[] = [];
    for (let i = 1; days.length < 2; i += 1) {
      const d = new Date(Date.parse(`${day}T12:00:00Z`) + i * 86_400_000);
      if (d.getUTCDay() !== 0) days.push(d.toISOString().slice(0, 10));
    }
    const { page, context, blocked } = await open('phone', 'light');
    try {
      await show(page, 'book');
      const form = page.locator('form[data-form="booking"]');
      const next = form.getByRole('button', { name: 'Next' });
      // One question at a time (owner, 2026-11-23): Next turns on once the step is answered.
      expect(await form.getByText('Step 1 of 5').isVisible()).toBe(true);
      expect(await next.isDisabled()).toBe(true);
      await form.locator('label[for="b-import"]').click();
      expect(await form.getByText('Step 1 of 6').isVisible()).toBe(true);
      await next.click();
      // Import help adds the inventory step.
      await form.locator('label[for="b-sheet"]').click();
      expect(await form.getByText("Don't attach your spreadsheet here.").isVisible()).toBe(true);
      expect(await next.isDisabled()).toBe(true);
      await form.getByLabel('About how many items?').selectOption('from_100_to_500');
      await next.click();
      await form.locator('label[for="b-visit"]').click();
      await next.click();
      // In person: the city, then the two times.
      await form.getByLabel('Your city').selectOption('Ajax');
      await form.getByLabel('First choice: day').fill(days[0] ?? '');
      await form.getByLabel('Second choice: day').fill(days[1] ?? '');
      await form.locator('#b-period2').selectOption('late_afternoon');
      await next.click();
      await form.getByLabel('Your name').fill('Sam Lee');
      await form.getByLabel('Email', { exact: true }).fill('sam@example.com');
      await form.getByLabel('Business name').fill('Northside Print');
      await form.getByLabel('Industry').selectOption('signs_printing');
      await form.getByLabel('Number of locations').selectOption('two_to_three');
      await form
        .getByLabel("People who'll use the app (an estimate)")
        .selectOption('six_to_fifteen');
      await reviewShot(page, 'book-filled-390-light');
      await next.click();
      expect(await form.getByText('Step 6 of 6').isVisible()).toBe(true);
      await form.getByRole('button', { name: 'Send request' }).click();
      const done = page.locator('[data-book-done]');
      await expect.poll(() => done.isVisible(), ANSWER).toBe(true);
      expect(await done.getByText('Request sent. Thank you!').isVisible()).toBe(true);
      expect(await done.locator('[data-done="email"]').textContent()).toBe('sam@example.com');
      expect(await done.locator('[data-done="city"]').textContent()).toBe('Ajax');
      expect(await form.isVisible()).toBe(false);
      await reviewShot(page, 'book-sent-390-light');
      expect(await stored('siteBookingRequests')).toEqual([
        expect.objectContaining({
          topic: 'import_help',
          importMethod: 'spreadsheet',
          meeting: 'in_person',
          city: 'Ajax',
          times: [
            { date: days[0], period: 'morning' },
            { date: days[1], period: 'late_afternoon' },
          ],
          status: 'new',
          page: 'book',
        }),
      ]);
      expect(blocked).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('switched off: the page says it couldn’t send, and nothing is stored', async () => {
    await formsOn(false);
    const { page, context } = await open('phone', 'dark');
    try {
      await show(page, 'waitlist');
      const form = page.locator('.view:not([hidden]) form[data-form="waitlist"]').first();
      await form.getByLabel('Work email').fill('sam@example.com');
      await form.getByRole('button').click();
      await expect
        .poll(() => form.locator('.form-msg').textContent())
        .toBe('We couldn’t send that. Try again later, or email hello@pilotbin.com.');
      expect(await stored('siteWaitlist')).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
