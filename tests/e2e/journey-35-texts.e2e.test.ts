import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, Timestamp } from 'firebase/firestore';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asAdmin } from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { seedConfig } from '../support/config';
import {
  assertProjectIsDemo,
  emulators,
  PROJECT_ID,
  readRepoFile,
  REPO_ROOT,
} from '../support/emulators';
import { guardNetwork, launchChrome } from './support/browser';
import {
  axeViolations,
  inviteAndAccept,
  managerWithCompany,
  openSettingsTab,
  pageWidths,
  reviewShot,
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 35: the company's low-stock texts (D-202), at 390 px (touch) and 1280 px, light and
 * dark. On Ultra, a manager turns texts on for one chosen employee in Settings → My notifications;
 * the employee is asked on Home, has Text alerts in the account menu, opens it from Add my number
 * and asks for a code (the emulator never has Twilio's credentials, so it stops at "Texts aren't
 * available right now": nothing is ever texted); then No thanks, remembered after a reload; the
 * manager sees "Turned texts off". What a text says and who gets it is the functions suite's,
 * against a fake Twilio (dispatch.test.ts). No sideways scroll, no axe violation.
 */
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false },
} as const;
const SEED = JSON.parse(readRepoFile('scripts/seed/config.json')) as Record<
  string,
  Record<string, unknown>
>;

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

describe.each(Object.entries(DEVICES))(
  'journey 35 (the company’s low-stock texts, D-202) at %s',
  (name, device) => {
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
      // Texts switched on for the project (still no Twilio credentials in the emulator).
      await seedConfig(env, {
        config: {
          featureFlags: {
            ...(SEED['platformConfig/global']?.['featureFlags'] as object),
            smsAlerts: true,
          },
          sms: { fromNumber: '+18885550100' },
        },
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

    async function checkAndShoot(page: Page, label: string) {
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme });
        const [scrollWidth, clientWidth] = await pageWidths(page);
        expect(scrollWidth, label).toBe(clientWidth);
        expect(await axeViolations(page), label).toEqual([]);
        await reviewShot(page, `texts-${label}-${width}-${colorScheme}`);
      }
      await page.emulateMedia({ colorScheme: 'light' });
    }

    it('a manager chooses an employee; the employee is asked on Home, opens Text alerts, says No thanks', async () => {
      const manager = await newPage();
      const { companyId } = await managerWithCompany(
        manager,
        site.url,
        `texts-${name}@example.com`,
        'Harbour Lights',
      );
      await manager.goto(`${site.url}/c/members/?company=${companyId}`);
      const employee = await newPage();
      await inviteAndAccept(manager, employee, `texts-staff-${name}@example.com`, 'Sam Staff');

      // The company on Ultra (D-202: Ultra has texts).
      await asAdmin(env, async (db) => {
        await setDoc(doc(db, 'plans/ultra'), {
          ...SEED['plans/ultra'],
          updatedAt: Timestamp.now(),
          updatedBy: 'test',
        });
        await setDoc(doc(db, `companies/${companyId}/billing/subscription`), {
          status: 'active',
          trialStartedAt: Timestamp.fromMillis(Date.now() - 3_600_000),
          trialEndsAt: Timestamp.fromMillis(Date.now() - 1_000),
          planId: 'ultra',
          currentPeriodEnd: Timestamp.fromMillis(Date.now() + 20 * 86_400_000),
          cancelAtPeriodEnd: false,
          provider: 'stripe',
          updatedAt: Timestamp.now(),
          version: 2,
        });
      });

      // The manager: Settings → Notifications → Low-stock texts, Chosen people, Sam.
      const settings = `${site.url}/c/settings/?company=${companyId}`;
      await manager.goto(settings);
      await openSettingsTab(manager, 'Notifications');
      // The switch's input is visually hidden: tap its label, as a person would (journey 2).
      await manager.getByText('Low-stock texts', { exact: true }).click();
      expect(await manager.getByRole('switch', { name: 'Low-stock texts' }).isChecked()).toBe(true);
      const card = manager.getByRole('form', { name: 'Who gets low-stock texts' });
      await card.getByRole('radio', { name: /^Chosen people/ }).check();
      const sam = card.getByRole('checkbox', { name: /Sam Staff/ });
      await sam.check();
      await card.getByText(/Employee · Hasn.t set up texts yet/).waitFor();
      await card.getByText('Nobody is getting texts yet.').waitFor();
      await card.getByRole('button', { name: 'Save' }).click();
      await card.getByText('Low-stock texts are on for the company.').waitFor();
      await checkAndShoot(manager, 'settings');

      // The employee: asked on Home, and Text alerts in the account menu.
      const home = `${site.url}/c/dashboard/?company=${companyId}`;
      await employee.goto(home);
      const invite = employee.getByRole('region', { name: 'Get low-stock texts?' });
      await invite
        .getByText(/A manager chose you to get a text when an item at Harbour Lights/)
        .waitFor();
      await employee.getByRole('button', { name: 'Account: Sam Staff' }).click();
      await employee.getByRole('menuitem', { name: 'Text alerts' }).waitFor();
      await employee.keyboard.press('Escape');
      await checkAndShoot(employee, 'home');

      // Add my number: the Text alerts page; a code request stops at the missing Twilio sender.
      await invite.getByRole('link', { name: 'Add my number' }).click();
      await employee.waitForURL((url) => url.pathname.startsWith('/c/text-alerts'));
      await employee.getByRole('heading', { name: 'Text alerts' }).waitFor();
      await employee.getByLabel('Mobile number').fill('416 555 0123');
      await employee.getByRole('button', { name: 'Text me a code' }).click();
      await employee.getByText('Texts aren’t available right now.').waitFor();
      await checkAndShoot(employee, 'text-alerts');

      // No thanks: the card goes, and stays gone after a reload.
      await employee.goto(home);
      await invite.getByRole('button', { name: 'No thanks' }).click();
      await invite.waitFor({ state: 'detached' });
      await employee.reload();
      await employee.getByRole('region', { name: 'Stock', exact: true }).waitFor();
      // Still chosen (the menu says so), so the card would come right after its one read.
      await employee.getByRole('button', { name: 'Account: Sam Staff' }).click();
      await employee.getByRole('menuitem', { name: 'Text alerts' }).waitFor();
      await employee.keyboard.press('Escape');
      await employee.waitForTimeout(1_500);
      expect(await invite.count()).toBe(0);

      // The manager sees it.
      await manager.reload();
      await openSettingsTab(manager, 'Notifications');
      await manager
        .getByRole('form', { name: 'Who gets low-stock texts' })
        .getByText('Employee · Turned texts off')
        .waitFor();
      // Nothing left the machine (the emulators and the local site only).
      for (const list of blocked) expect(list).toEqual([]);
    }, 300_000);
  },
);
