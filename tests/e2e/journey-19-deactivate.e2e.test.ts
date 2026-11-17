import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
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
  openSection,
  pageWidths,
  reviewShot,
  openSettingsTab,
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 19: deactivating and reactivating a company (D-120), at 390 px (touch) and 1280 px,
 * light and dark, over the real callables. A manager deactivates from Settings (a plain confirm
 * dialog); every member sees the banner and "deactivated" in the read-only notices, never the
 * trial; the bell is gone; the company leaves the employee's company list (a notice instead) but
 * opens read-only by its address; the manager reactivates from "Show deactivated companies (1)".
 * Then a trial that ended meanwhile: read-only again, for "trial ended".
 */
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false },
} as const;
const DAY = 86_400_000;
const INK = 'deactInkAAAAAAAAAAA1';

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

describe.each(Object.entries(DEVICES))('journey 19 (deactivate, D-120) at %s', (name, device) => {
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

  /** No sideways scroll, no axe violation, and the review shots in light and dark. */
  async function checkAndShoot(page: Page, label: string) {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      const [scrollWidth, clientWidth] = await pageWidths(page);
      expect(scrollWidth, label).toBe(clientWidth);
      expect(await axeViolations(page), label).toEqual([]);
      await reviewShot(page, `deactivate-${label}-${width}-${colorScheme}`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
  }

  const tap = async (target: Locator) => {
    if (name === 'phone') await target.tap();
    else await target.click();
  };

  it('deactivate, the read-only company for both roles, the list, reactivate; a trial that ended meanwhile', async () => {
    const manager = await newPage();
    const { companyId } = await managerWithCompany(
      manager,
      site.url,
      `deact-${name}@example.com`,
      'Harbour Lights',
    );
    const at = (page: string, extra = '') => `${site.url}/c/${page}/?company=${companyId}${extra}`;
    await manager.goto(at('members'));
    const employee = await newPage();
    await inviteAndAccept(manager, employee, `deact-staff-${name}@example.com`, 'Sam Staff');
    await asAdmin(env, async (db) => {
      await setDoc(
        doc(db, `companies/${companyId}/items/${INK}`),
        itemDoc({ name: 'Cyan ink', quantity: 2, minQuantity: 5 }),
      );
      await updateDoc(doc(db, `companies/${companyId}/meta/usage`), { itemCount: 1 });
    });

    // Deactivate from Settings: a plain confirm dialog naming the company.
    await manager.goto(at('dashboard'));
    await openSection(manager, 'Settings');
    await openSettingsTab(manager, 'Company status');
    await tap(manager.getByRole('button', { name: 'Deactivate company' }));
    const dialog = manager.getByRole('dialog', { name: 'Deactivate Harbour Lights?' });
    await dialog.getByText(/Nothing is deleted\./).waitFor();
    expect(await dialog.getByRole('textbox').count()).toBe(0);
    await checkAndShoot(manager, 'confirm');
    await tap(dialog.getByRole('button', { name: 'Deactivate' }));
    // The notice; the Company status card's line also starts with these words (D-158).
    await manager.getByText('Harbour Lights is deactivated.', { exact: true }).waitFor();
    await asAdmin(env, async (db) => {
      const company = await getDoc(doc(db, `companies/${companyId}`));
      expect(company.get('status')).toBe('deactivated');
    });

    // The manager: the banner with Reactivate; "deactivated" in the notices, never the trial.
    await manager.goto(at('items', `&q=cyan`));
    await manager.getByText(/^Harbour Lights was deactivated by Morgan Manager on /).waitFor();
    await manager
      .getByText(
        'This company is deactivated, so adding items is turned off. You can still view them.',
      )
      .waitFor();
    expect(await manager.getByText(/trial/i).count()).toBe(0);
    expect(
      await manager
        .getByRole('banner')
        .getByRole('button', { name: /^Notifications/ })
        .count(),
    ).toBe(0);
    await checkAndShoot(manager, 'manager');

    // The employee: the company list without it, and a notice to ask a manager.
    await employee.goto(`${site.url}/companies/`);
    await employee
      .getByText('Your company has been deactivated. Ask a manager if you need it back.')
      .waitFor();
    expect(await employee.getByRole('link', { name: /Harbour Lights/ }).count()).toBe(0);
    expect(await employee.getByRole('button', { name: /^Show deactivated/ }).count()).toBe(0);
    await checkAndShoot(employee, 'employee-list');
    // By its address: read-only, with the notice, and no Reactivate.
    await employee.goto(`${site.url}/c/items/item/?item=${INK}&company=${companyId}`);
    await employee.getByText(/You can view it; changes are turned off/).waitFor();
    await employee
      .getByText(
        'This company is deactivated, so stock changes are turned off. You can still view the item.',
      )
      .waitFor();
    expect(await employee.getByRole('button', { name: 'Reactivate' }).count()).toBe(0);
    await checkAndShoot(employee, 'employee-item');

    // The manager's company list: "Show deactivated companies (1)" (open, nothing else being
    // active), and Reactivate there.
    await manager.goto(`${site.url}/companies/`);
    await manager.getByText('No active companies.').waitFor();
    const off = manager.getByRole('list', { name: 'Deactivated companies' });
    await off.getByText('Harbour Lights', { exact: true }).first().waitFor();
    await checkAndShoot(manager, 'list');
    await tap(manager.getByRole('button', { name: 'Reactivate Harbour Lights' }));
    await manager.getByText('Harbour Lights is active again.').waitFor();
    await manager
      .getByRole('link', { name: /Harbour Lights/ })
      .first()
      .waitFor();
    await manager.goto(at('items'));
    await manager.getByRole('heading', { level: 1, name: 'Items' }).waitFor();
    expect(await manager.getByText(/is deactivated/).count()).toBe(0);

    // A trial that ends while deactivated: "deactivated" first, "trial ended" after reactivating.
    await manager.goto(at('settings'));
    await openSettingsTab(manager, 'Company status');
    await tap(manager.getByRole('button', { name: 'Deactivate company' }));
    await tap(
      manager.getByRole('dialog', { name: 'Deactivate Harbour Lights?' }).getByRole('button', {
        name: 'Deactivate',
      }),
    );
    await manager.getByText('Harbour Lights is deactivated.', { exact: true }).waitFor();
    await asAdmin(env, async (db) => {
      await updateDoc(doc(db, `companies/${companyId}/billing/subscription`), {
        status: 'trial_expired',
        trialEndsAt: Timestamp.fromMillis(Date.now() - DAY),
      });
    });
    await manager.goto(at('settings'));
    await manager
      .getByText(
        'This company is deactivated, so changes are turned off. You can still view the settings.',
      )
      .waitFor();
    // The banner's Reactivate (first on the page): the banner goes, the access is read again.
    await tap(manager.getByRole('button', { name: 'Reactivate' }).first());
    await manager
      .getByText(/is deactivated/)
      .first()
      .waitFor({ state: 'detached' });
    await manager
      .getByText(
        'Your trial has ended, so changes are turned off. You can still view the settings.',
      )
      .waitFor();
    await checkAndShoot(manager, 'trial-after');

    for (const list of blocked) expect(list).toEqual([]);
  }, 300_000);
});
