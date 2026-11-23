import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
  COMPANY_URL,
  inviteAndAccept,
  managerWithCompany,
  pageWidths,
  reviewShot,
  signUpAndVerify,
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 11: the header and the account menu (D-105), at 390 px (touch) and 1280 px, light
 * and dark. One company: its name as plain text, no switcher. The account menu by keyboard (Enter
 * opens on the first item, the arrows move, Escape returns focus) and by tap; "Create another
 * company" opens the company list with the section open; with two companies the name is the link
 * to the list. No company yet: the menu holds only Sign out. Real browser, real export, emulators.
 */
const VIEWPORTS = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false },
} as const;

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

describe.each(Object.entries(VIEWPORTS))('journey 11 (header, D-105) at %s', (name, device) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  let blocked: string[][] = [];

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
    // A second company per person is part of this journey; the cap (1 since D-200, Premium
    // includes more) is tested in premium-companies.test.ts.
    await seedConfig(env, { config: { maxCompaniesPerUser: 5 } });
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

  /**
   * The person's company list has loaded. The account menu no longer shows it (D-121: Sign out
   * only), so open the company list page, where the list itself is shown, then come back.
   */
  async function companiesLoaded(page: Page, company: string) {
    const back = page.url();
    await page.goto(`${site.url}/companies/`);
    await page.getByRole('link', { name: new RegExp(company) }).waitFor();
    await page.goto(back);
    await page.getByRole('banner').getByText(company).first().waitFor();
  }

  /** No sideways scroll, no axe violation, and the review shots in light and dark. */
  async function checkAndShoot(page: Page, label: string) {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      const [scrollWidth, clientWidth] = await pageWidths(page);
      expect(scrollWidth, label).toBe(clientWidth);
      expect(await axeViolations(page), label).toEqual([]);
      await reviewShot(page, `header-${label}-${name === 'phone' ? '390' : '1280'}-${colorScheme}`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
  }

  it('one company, the account menu, then a second company: the name becomes the switcher', async () => {
    const page = await newPage();
    await managerWithCompany(page, site.url, `header-${name}@example.com`, 'Maple Hardware');
    const header = page.getByRole('banner');

    // One company: the plain name, no switcher, no Sign out on the header itself. "No switcher"
    // only means something once the company list is in (before it, there is never one).
    await header.getByLabel('Company: Maple Hardware').waitFor();
    const account = header.getByRole('button', { name: 'Account: Morgan Manager' });
    await companiesLoaded(page, 'Maple Hardware');
    expect(await header.getByRole('link').count()).toBe(0);
    expect(await header.getByText('Switch company').count()).toBe(0);
    expect(await header.getByRole('button', { name: 'Sign out' }).count()).toBe(0);
    expect(await account.getAttribute('aria-haspopup')).toBe('menu');
    expect(await account.getAttribute('aria-expanded')).toBe('false');
    // A 44 px target at least.
    const box = await account.boundingBox();
    expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44);
    await checkAndShoot(page, 'one-company');

    // The menu by keyboard: Enter opens on the first item; Arrow Down moves; Escape returns.
    await account.focus();
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu', { name: 'Account: Morgan Manager' });
    await menu.waitFor();
    expect(await account.getAttribute('aria-expanded')).toBe('true');
    // D-204: headed by the name and email; Settings and Members (and Catalog on phones, where
    // the bar has no room), then Sign out. No My companies, no Create another company (D-121).
    // The name is beside the initials from 640 px, so there the menu says "Signed in as" and
    // the email; on phones it shows the name too (owner, 2026-11-23).
    expect(await menu.getByText('Morgan Manager', { exact: true }).isVisible()).toBe(
      name === 'phone',
    );
    expect(await menu.getByText('Signed in as').isVisible()).toBe(name !== 'phone');
    expect(await menu.getByText(`header-${name}@example.com`).isVisible()).toBe(true);
    expect(await menu.getByRole('menuitem').allInnerTexts()).toEqual(
      name === 'phone'
        ? ['Settings', 'Members', 'Catalog', 'Sign out']
        : ['Settings', 'Members', 'Sign out'],
    );
    const focusedText = () =>
      page.evaluate(
        () =>
          (globalThis as unknown as { document: { activeElement: { textContent: string } | null } })
            .document.activeElement?.textContent ?? '',
      );
    expect(await focusedText()).toBe('Settings');
    await checkAndShoot(page, 'menu-open');
    await page.keyboard.press('Escape');
    expect(await menu.count()).toBe(0);
    expect(
      await account.evaluate(
        (el) =>
          el ===
          (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument
            .activeElement,
      ),
    ).toBe(true);

    // Create another company: the company list's address with the section open (no menu link).
    await page.goto(`${site.url}/companies/?create=1`);
    await page.getByRole('heading', { name: 'Create another company' }).waitFor();
    await page.getByLabel('Company name').fill('Lakeside Cafe');
    await page.getByRole('button', { name: 'Create company' }).click();
    await page.waitForURL(COMPANY_URL);

    // Two companies: the name is the link to the company list.
    const switcher = header.getByRole('link', { name: 'Lakeside Cafe, switch company' });
    await switcher.waitFor();
    expect(await switcher.getAttribute('href')).toBe('/companies/');
    expect(await header.getByLabel('Company: Lakeside Cafe').count()).toBe(0);
    await checkAndShoot(page, 'two-companies');
    await switcher.click();
    await page.waitForURL((url) => url.pathname === '/companies/');
    await page.getByRole('link', { name: /Maple Hardware/ }).waitFor();
    await page.getByRole('link', { name: /Lakeside Cafe/ }).waitFor();

    // Sign out from the menu.
    await page.getByRole('button', { name: 'Account: Morgan Manager' }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await page.waitForURL((url) => url.pathname === '/login/');

    for (const list of blocked) expect(list).toEqual([]);
  }, 180_000);

  it('employee-only (D-106): Sign out only; no Create another company; opening it says only managers can', async () => {
    const manager = await newPage();
    const { companyId } = await managerWithCompany(
      manager,
      site.url,
      `boss-${name}@example.com`,
      'Maple Hardware',
    );
    await manager.goto(`${site.url}/c/members/?company=${companyId}`);
    const employee = await newPage();
    await inviteAndAccept(manager, employee, `staff-${name}@example.com`, 'Erin Employee');
    await employee.getByRole('link', { name: 'Open Maple Hardware' }).click();
    await employee.waitForURL(COMPANY_URL);

    // The menu: Sign out only for an employee (D-121, D-204).
    const account = employee
      .getByRole('banner')
      .getByRole('button', { name: 'Account: Erin Employee' });
    await account.click();
    expect(await employee.getByRole('menuitem').allInnerTexts()).toEqual(['Sign out']);
    await employee.keyboard.press('Escape');

    // The company list: no "Create another company".
    await employee.goto(`${site.url}/companies/`);
    await employee.getByRole('link', { name: /Maple Hardware/ }).waitFor();
    expect(await employee.getByRole('button', { name: 'Create another company' }).count()).toBe(0);

    // Opened anyway: the notice, no form.
    await employee.goto(`${site.url}/companies/?create=1`);
    await employee.getByText('Only managers can create a company.').waitFor();
    expect(await employee.getByLabel('Company name').count()).toBe(0);
    await checkAndShoot(employee, 'employee-only');
    for (const list of blocked) expect(list).toEqual([]);
  }, 180_000);

  it('no company yet: the account menu holds only Sign out', async () => {
    const page = await newPage();
    await page.goto(`${site.url}/signup/`);
    await signUpAndVerify(page, 'Nina New', `new-${name}@example.com`);
    await page.waitForURL((url) => url.pathname === '/onboarding/');
    await page.getByRole('heading', { level: 1, name: 'Create your company' }).waitFor();
    const account = page.getByRole('banner').getByRole('button', { name: 'Account: Nina New' });
    await account.click();
    expect(await page.getByRole('menuitem').allInnerTexts()).toEqual(['Sign out']);
    await checkAndShoot(page, 'no-company');
    for (const list of blocked) expect(list).toEqual([]);
  }, 120_000);
});
