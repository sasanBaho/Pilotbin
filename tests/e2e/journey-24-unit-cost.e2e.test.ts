import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { itemDocSchema } from '@pilotbin/shared';
import { doc, setDoc } from 'firebase/firestore';
import type { Browser, BrowserContext, Locator, Page } from 'playwright-core';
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
import { itemDoc } from '../support/items';
import { guardNetwork, launchChrome } from './support/browser';
import {
  axeViolations,
  inviteAndAccept,
  managerWithCompany,
  pageWidths,
  reviewShot,
  openSettingsTab,
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 24: unit cost and currency (D-136 §8), at 390 px (touch) and 1280 px, light and
 * dark, with a manager and an employee in two browser contexts. The manager keeps USD, gives an
 * item a cost of 12.50 through Edit ("$12.50 per box"), then changes the currency to CAD: the cost
 * still reads 12.50, now "CA$12.50". The employee sees no cost (and no field in Edit) until the
 * manager turns "See item costs" on, then without a reload; turned off again, it goes.
 */
const DEVICES = {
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

const INK = 'inkAAAAAAAAAAAAAAAA4';

async function seedItem(companyId: string) {
  await asAdmin(env, async (db) => {
    await setDoc(
      doc(db, `companies/${companyId}/items/${INK}`),
      itemDocSchema.parse({ ...itemDoc({ name: 'Cyan ink', quantity: 6 }), unit: 'box' }),
    );
  });
}

describe.each(Object.entries(DEVICES))('journey 24 (unit cost, D-136) at %s', (name, device) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  const width = name === 'phone' ? '390' : '1280';

  async function newPage(): Promise<Page> {
    const context = await browser.newContext(device);
    await guardNetwork(context);
    contexts.push(context);
    const page = await context.newPage();
    pages.push(page);
    return page;
  }

  beforeEach(async () => {
    await env.clearFirestore();
    await clearAuth();
    await seedConfig(env);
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
      await reviewShot(page, `unit-cost-${label}-${width}-${colorScheme}`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
  }

  const tap = async (target: Locator) => {
    if (name === 'phone') await target.tap();
    else await target.click();
  };
  const region = (page: Page, title: string) => page.getByRole('region', { name: title });
  /** The Details row's value, by its label. */
  const costRow = (page: Page) =>
    page
      .locator('dl > div')
      .filter({ has: page.locator('dt', { hasText: /^Unit cost$/ }) })
      .locator('dd');
  const employees = (page: Page) => region(page, 'What employees can do');
  async function setSeeCosts(page: Page, on: boolean) {
    await openSettingsTab(page, 'Employees');
    const toggle = employees(page).getByRole('switch', { name: 'See item costs' });
    if ((await toggle.isChecked()) !== on) {
      // The switch's input is visually hidden: tap its label, as a person would (journey 2).
      await tap(employees(page).getByText('See item costs', { exact: true }));
    }
    await tap(employees(page).getByRole('button', { name: 'Save' }));
    await employees(page).getByText('Saved.').waitFor();
  }

  it('a cost in USD, relabelled CAD; the employee sees it only while "See item costs" is on', async () => {
    const manager = await newPage();
    const { companyId } = await managerWithCompany(
      manager,
      site.url,
      `unit-cost-${name}@example.com`,
      'Harbour Lights',
    );
    const at = (page: string, extra = '') => `${site.url}/c/${page}/?company=${companyId}${extra}`;
    const itemPage = at('items/item', `&item=${INK}`);
    await manager.goto(at('members'));
    const employee = await newPage();
    await inviteAndAccept(manager, employee, `unit-cost-staff-${name}@example.com`, 'Sam Staff');
    await seedItem(companyId);

    // 1. Settings: USD (nothing stored), the line under it; "See item costs" off, last.
    await manager.goto(at('settings'));
    // The currency is in the Company card (D-158).
    const currency = manager.getByRole('region', { name: 'Company', exact: true });
    await currency.waitFor();
    expect(await currency.getByRole('combobox', { name: 'Currency' }).inputValue()).toBe('USD');
    await currency
      .getByText("Costs already entered keep their numbers; they aren't converted.")
      .waitFor();
    await openSettingsTab(manager, 'Employees');
    expect(
      await employees(manager).getByRole('switch', { name: 'See item costs' }).isChecked(),
    ).toBe(false);
    await checkAndShoot(manager, 'settings');

    // 2. The manager gives the item a cost: "—" with Edit, then 12.50 in Edit.
    await manager.goto(itemPage);
    await manager.getByRole('heading', { level: 1, name: 'Cyan ink' }).waitFor();
    await costRow(manager).getByText('—').waitFor();
    await tap(costRow(manager).getByRole('link', { name: 'Edit the unit cost' }));
    await manager.getByRole('heading', { level: 1, name: 'Edit item' }).waitFor();
    const field = manager.getByLabel('Unit cost');
    await field.fill('12.505');
    await tap(manager.getByRole('button', { name: 'Save changes' }));
    await manager.getByText('Use at most 2 decimals.').waitFor();
    await field.fill('12.50');
    await checkAndShoot(manager, 'edit-manager');
    await tap(manager.getByRole('button', { name: 'Save changes' }));
    await manager.getByRole('heading', { level: 1, name: 'Cyan ink' }).waitFor();
    await costRow(manager).getByText('$12.50 per box', { exact: true }).waitFor();
    await checkAndShoot(manager, 'item-usd');

    // 3. The employee: no row while "See item costs" is off (its default).
    await employee.goto(itemPage);
    await employee.getByRole('heading', { level: 1, name: 'Cyan ink' }).waitFor();
    await employee.getByRole('heading', { name: 'Details' }).waitFor();
    expect(await costRow(employee).count()).toBe(0);

    // 4. The currency to CAD: a relabel, never a conversion (the same 12.50, now CA$).
    await manager.goto(at('settings'));
    const company = manager.getByRole('region', { name: 'Company', exact: true });
    await company.getByRole('combobox', { name: 'Currency' }).selectOption('CAD');
    await tap(company.getByRole('button', { name: 'Save' }));
    await company.getByText('Saved.').waitFor();

    // 5. "See item costs" on: the employee's open page shows it without a reload.
    await setSeeCosts(manager, true);
    await costRow(employee).getByText('CA$12.50 per box', { exact: true }).waitFor();
    expect(await costRow(employee).getByRole('link').count()).toBe(0);
    await checkAndShoot(employee, 'item-employee-cad');

    // 6. Off again: it goes from the open page, still without a reload.
    await setSeeCosts(manager, false);
    await expect.poll(() => costRow(employee).count(), { timeout: 10_000 }).toBe(0);

    // The manager's page reads CA$12.50 too: the number never changed.
    await manager.goto(itemPage);
    await costRow(manager).getByText('CA$12.50 per box', { exact: true }).waitFor();

    // Activity: what happened, never an amount.
    await manager.goto(at('activity'));
    await manager.getByText(/added a unit cost to “Cyan ink”/).waitFor();
    await manager.getByText(/changed the currency from USD to CAD/).waitFor();
    await manager.getByText(/let employees see item costs/).waitFor();
    await manager.getByText(/stopped employees seeing item costs/).waitFor();
    expect(await manager.getByText(/12[.,]50/).count()).toBe(0);
  });
});
