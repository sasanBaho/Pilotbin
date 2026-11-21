import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { previousMonth, usageMonthKey } from '@pilotbin/shared';
import { doc, getDoc, setDoc, Timestamp } from 'firebase/firestore';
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
  pageWidths,
  reviewShot,
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 34: the monthly leaderboard (D-201), at 390 px (touch) and 1280 px, light and dark.
 * The employee's points this month and last (seeded: the scoring itself is the emulator suite's)
 * on both Homes, the employee's row as "You" and crowned as last month's leader; the manager
 * thanks them with a suggested reward, the card goes; the employee reads the thank-you and closes
 * it for good. No sideways scroll, no axe violation.
 */
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false },
} as const;
const DAY = 86_400_000;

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

/** "2026-11" → "November". */
const monthName = (month: string) =>
  new Intl.DateTimeFormat('en-CA', { month: 'long', timeZone: 'UTC' }).format(
    new Date(`${month}-01T00:00:00Z`),
  );

describe.each(Object.entries(DEVICES))(
  'journey 34 (the monthly leaderboard, D-201) at %s',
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
      await seedConfig(env);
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
        await reviewShot(page, `leaderboard-${label}-${width}-${colorScheme}`);
      }
      await page.emulateMedia({ colorScheme: 'light' });
    }

    it('the board on both Homes; the manager thanks the leader; the leader reads it and closes it', async () => {
      const manager = await newPage();
      const { companyId } = await managerWithCompany(
        manager,
        site.url,
        `leader-${name}@example.com`,
        'Harbour Lights',
      );
      await manager.goto(`${site.url}/c/members/?company=${companyId}`);
      const employee = await newPage();
      const employeeUid = await inviteAndAccept(
        manager,
        employee,
        `leader-staff-${name}@example.com`,
        'Sam Staff',
      );

      // This month and last, in the company's own zone; Sam has 3 now and led last month with 30.
      let timeZone = 'UTC';
      await asAdmin(env, async (db) => {
        const company = await getDoc(doc(db, `companies/${companyId}`));
        timeZone = String(company.data()?.['timezone'] ?? 'UTC');
      });
      const month = usageMonthKey(Date.now(), timeZone);
      const last = previousMonth(month);
      await asAdmin(env, async (db) => {
        await setDoc(doc(db, `companies/${companyId}/leaderboard/${employeeUid}`), {
          uid: employeeUid,
          name: 'Sam Staff',
          month,
          points: 3,
          lastPointAt: Timestamp.now(),
          prevMonth: last,
          prevPoints: 30,
          prevLastPointAt: Timestamp.fromMillis(Date.now() - 20 * DAY),
          updatedAt: Timestamp.now(),
        });
      });
      const dashboard = `${site.url}/c/dashboard/?company=${companyId}`;
      const boardOf = (page: Page) =>
        page.getByRole('region', { name: `Leaderboard · ${monthName(month)}` });

      // The employee: their row as "You", crowned, and last month's line.
      await employee.goto(dashboard);
      const own = boardOf(employee);
      await own.getByText('Sam Staff (You)').waitFor();
      expect(await own.getByRole('listitem').first().innerText()).toMatch(/3 updates/);
      await own.getByText("Last month's leader").waitFor();
      await own.getByText(`${monthName(last)}'s leader: Sam Staff · 30 updates`).waitFor();
      await checkAndShoot(employee, 'employee');

      // The manager: the same board (no "You"), and the leader's card.
      await manager.goto(dashboard);
      await boardOf(manager).getByText('Sam Staff', { exact: true }).waitFor();
      const leaderCard = manager.getByRole('region', { name: `${monthName(last)}'s leader` });
      await leaderCard.getByText('Sam Staff · 30 updates').waitFor();
      await checkAndShoot(manager, 'manager');
      await leaderCard.getByRole('button', { name: 'Send thanks' }).click();
      const dialog = manager.getByRole('dialog', { name: 'Thank Sam Staff' });
      await dialog.getByRole('button', { name: 'Lunch on us' }).click();
      expect(await dialog.getByLabel('Reward (optional)').inputValue()).toBe('Lunch on us');
      expect(await axeViolations(manager)).toEqual([]);
      await dialog.getByRole('button', { name: 'Send', exact: true }).click();
      await leaderCard.getByText('Thanks sent to Sam Staff.').waitFor();
      // Thanked: gone for every manager, after a reload too.
      await manager.reload();
      await boardOf(manager).getByText('Sam Staff', { exact: true }).waitFor();
      expect(await leaderCard.count()).toBe(0);

      // The employee reads it on their Home and closes it, for good.
      await employee.reload();
      const thanks = employee.getByRole('region', { name: 'Thank you from Morgan Manager' });
      await thanks.getByText(`You led ${monthName(last)} with 30 updates.`).waitFor();
      await thanks.getByText('Reward: Lunch on us').waitFor();
      await checkAndShoot(employee, 'thanked');
      await thanks.getByRole('button', { name: 'Close' }).click();
      await thanks.waitFor({ state: 'detached' });
      await employee.reload();
      await boardOf(employee).getByText('Sam Staff (You)').waitFor();
      expect(await thanks.count()).toBe(0);
      // Nothing left the machine (the emulators and the local site only).
      for (const list of blocked) expect(list).toEqual([]);
    }, 300_000);
  },
);
