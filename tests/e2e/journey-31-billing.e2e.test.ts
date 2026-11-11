import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asAdmin } from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { SEED, seedConfig } from '../support/config';
import {
  assertProjectIsDemo,
  emulators,
  PROJECT_ID,
  readRepoFile,
  REPO_ROOT,
} from '../support/emulators';
import { itemDoc } from '../support/items';
import { guardNetwork, launchChrome } from './support/browser';
import {
  axeViolations,
  inviteAndAccept,
  managerWithCompany,
  pageWidths,
  reviewShot,
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 31: billing after a failed payment (D-178 slice 6), at 390 px (touch) and 1280 px,
 * light and dark, over the real callables and rules. No Stripe: the subscription states are
 * seeded as the webhook would write them, and Checkout stays off (`featureFlags.billingCheckout`
 * unset), so the billing page never calls Stripe. A paying Starter company whose payment failed:
 * the manager sees the past-due banner with the date and goes to the billing page (the status,
 * usage against Starter's limits, Manage billing); the employee sees no banner. Then the grace
 * period ends: read-only, for both, and the manager's link says to update the card.
 */
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false },
} as const;
const DAY = 86_400_000;
const INK = 'billInkAAAAAAAAAAAA1';

let env: RulesTestEnvironment;
let site: { url: string; close: () => Promise<void> };
let browser: Browser;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  site = await serveStaticSite();
  browser = await launchChrome();
});

afterAll(async () => {
  await browser.close();
  await site.close();
  await env.cleanup();
});

describe.each(Object.entries(DEVICES))('journey 31 (billing, D-178) at %s', (name, device) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  let blocked: string[][] = [];
  const width = name === 'phone' ? '390' : '1280';

  async function newPage(): Promise<Page> {
    const context = await browser.newContext(device);
    blocked.push(await guardNetwork(context));
    contexts.push(context);
    const page = await context.newPage();
    pages.push(page);
    return page;
  }

  beforeEach(async () => {
    await env.clearFirestore();
    await clearAuth();
    await seedConfig(env);
    await asAdmin(env, async (db) => {
      await setDoc(doc(db, 'plans/starter'), {
        ...SEED['plans/starter'],
        updatedAt: Timestamp.now(),
        updatedBy: 'test',
      });
    });
    blocked = [];
  });

  afterEach(async (testContext) => {
    if (testContext.task.result?.state === 'fail') {
      mkdirSync(`${REPO_ROOT}coverage/e2e`, { recursive: true });
      for (const [i, page] of pages.entries()) {
        await page.screenshot({
          path: `${REPO_ROOT}coverage/e2e/${name}-${testContext.task.name.replace(/\W+/g, '-')}-${String(i)}.png`,
          fullPage: true,
        });
      }
    }
    for (const context of contexts.splice(0)) await context.close();
    pages.length = 0;
  });

  /** No sideways scroll, no axe violation, and the review shots in light and dark. */
  async function checkAndShoot(page: Page, label: string) {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      const [scrollWidth, clientWidth] = await pageWidths(page);
      expect(scrollWidth, label).toBe(clientWidth);
      expect(await axeViolations(page), label).toEqual([]);
      await reviewShot(page, `billing-${label}-${width}-${colorScheme}`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
  }

  it('past due: the manager’s banner, the billing page with usage; then read-only after the grace period', async () => {
    const manager = await newPage();
    const { companyId } = await managerWithCompany(
      manager,
      site.url,
      `billing-${name}@example.com`,
      'Harbour Lights',
    );
    const at = (page: string) => `${site.url}/c/${page}/?company=${companyId}`;
    await manager.goto(at('members'));
    const employee = await newPage();
    await inviteAndAccept(manager, employee, `billing-staff-${name}@example.com`, 'Sam Staff');

    // As the webhook writes it: Starter, monthly in USD, a payment failed a day ago, 6 days left.
    const now = Date.now();
    const subscription = (graceEndsAt: number) => ({
      status: 'past_due',
      planId: 'starter',
      planInterval: 'month',
      currency: 'usd',
      provider: 'stripe',
      providerCustomerId: 'cus_e2eTest1',
      providerSubscriptionId: 'sub_e2eTest1',
      providerStatus: 'past_due',
      currentPeriodStart: Timestamp.fromMillis(now - 2 * DAY),
      currentPeriodEnd: Timestamp.fromMillis(now + 28 * DAY),
      lastPaymentFailureAt: Timestamp.fromMillis(now - DAY),
      graceEndsAt: Timestamp.fromMillis(graceEndsAt),
      cancelAtPeriodEnd: false,
    });
    await asAdmin(env, async (db) => {
      await setDoc(
        doc(db, `companies/${companyId}/items/${INK}`),
        itemDoc({ name: 'Cyan ink', quantity: 2, minQuantity: 5 }),
      );
      await updateDoc(doc(db, `companies/${companyId}/meta/usage`), { itemCount: 1 });
      await updateDoc(
        doc(db, `companies/${companyId}/billing/subscription`),
        subscription(now + 6 * DAY),
      );
    });

    // The manager: the banner with the date, still able to make changes.
    await manager.goto(at('dashboard'));
    const banner = manager.getByRole('status').filter({ hasText: 'A payment failed.' });
    await banner.waitFor();
    expect(await banner.textContent()).toMatch(
      /^A payment failed\. Update your card by \w{3} \d{1,2} \w{3} to keep making changes\. Manage billing$/,
    );
    await checkAndShoot(manager, 'banner');

    // Its link: the billing page, with where it stands, usage against Starter, Manage billing.
    await banner.getByRole('link', { name: 'Manage billing' }).click();
    await manager.waitForURL((url) => url.pathname === '/c/billing/');
    await manager.getByRole('heading', { level: 1, name: 'Billing' }).waitFor();
    await manager.getByText(/^Payment failed: update your card by /).waitFor();
    const usage = manager.getByRole('region', { name: 'Usage' });
    await usage.waitFor();
    const meters = await usage.getByRole('meter').all();
    const values: (string | null)[] = [];
    for (const meter of meters) values.push(await meter.getAttribute('aria-valuetext'));
    expect(values).toEqual(['1 of 200', '2 of 3', '0 MB of 1 GB']);
    await manager.getByRole('button', { name: 'Manage billing' }).waitFor();
    expect(await manager.getByRole('button', { name: /^Subscribe/ }).count()).toBe(0);
    await checkAndShoot(manager, 'page');

    // The employee: no banner (billing is the managers'), and changes still work.
    await employee.goto(at('dashboard'));
    await employee.getByRole('heading', { level: 1 }).first().waitFor();
    expect(await employee.getByText('A payment failed.').count()).toBe(0);
    expect(await employee.getByText(/changes are turned off/).count()).toBe(0);

    // The grace period ends: read-only for both; the manager's link is to update the card.
    await asAdmin(env, async (db) => {
      await updateDoc(
        doc(db, `companies/${companyId}/billing/subscription`),
        subscription(Date.now() - 1000),
      );
    });
    await manager.goto(at('dashboard'));
    const readOnly = manager
      .getByRole('status')
      .filter({ hasText: 'A payment failed and the grace period is over.' });
    await readOnly.waitFor();
    expect(await readOnly.textContent()).toBe(
      'A payment failed and the grace period is over. You can still view your data, but changes are turned off. Update your card',
    );
    expect(
      await readOnly.getByRole('link', { name: 'Update your card' }).getAttribute('href'),
    ).toContain('/c/billing/');
    await checkAndShoot(manager, 'read-only');
    await employee.goto(at('dashboard'));
    await employee.getByText('A payment failed and the grace period is over.').waitFor();
    expect(await employee.getByRole('link', { name: 'Update your card' }).count()).toBe(0);

    for (const list of blocked) expect(list).toEqual([]);
  }, 300_000);
});
