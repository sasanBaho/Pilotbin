import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { itemDocSchema } from '@pilotbin/shared';
import { doc, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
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
 * E2E journey 23: employee permission switches (D-135), at 390 px (touch) and 1280 px, light and
 * dark, with a manager and an employee in two browser contexts. Defaults: the employee adds items
 * with stock levels and has no Edit. The manager turns "Edit item details" on in Settings; the
 * employee's Edit appears without a reload, and an edit saves details only (no unit). The manager
 * turns "Add items" and "Receive deliveries" off: Add item and Duplicate go, Receive delivery goes
 * from an order, and the Update dialog says to tell a manager. An employee's open Edit, saved after
 * a manager turned editing off, says so. A deactivated company turns every switch and action off,
 * with the reason.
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

const INK = 'inkAAAAAAAAAAAAAAAA3';
const TONER = 'tonerAAAAAAAAAAAAAA3';

async function seedItems(companyId: string) {
  await asAdmin(env, async (db) => {
    for (const [id, name, quantity] of [
      [INK, 'Cyan ink', 6],
      [TONER, 'Black toner', 1],
    ] as const) {
      await setDoc(
        doc(db, `companies/${companyId}/items/${id}`),
        itemDocSchema.parse({ ...itemDoc({ name, quantity, minQuantity: 4 }), unit: 'box' }),
      );
    }
  });
}

/** A date key a few days ahead: inside the range in any zone the company might have. */
const ahead = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

describe.each(Object.entries(DEVICES))(
  'journey 23 (employee switches, D-135) at %s',
  (name, device) => {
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
        await reviewShot(page, `switches-${label}-${width}-${colorScheme}`);
      }
      await page.emulateMedia({ colorScheme: 'light' });
    }

    const tap = async (target: Locator) => {
      if (name === 'phone') await target.tap();
      else await target.click();
    };
    const section = (page: Page) => page.getByRole('region', { name: 'What employees can do' });
    const toggle = (page: Page, label: string) =>
      section(page).getByRole('switch', { name: label });
    /** Sets the switches named, then Save; the others stay as they are. */
    async function saveSwitches(page: Page, wanted: Record<string, boolean>) {
      for (const [label, on] of Object.entries(wanted)) {
        // The switch's input is visually hidden: tap its label, as a person would (journey 2).
        if ((await toggle(page, label).isChecked()) !== on) {
          await tap(section(page).getByText(label, { exact: true }));
        }
      }
      await tap(section(page).getByRole('button', { name: 'Save' }));
      await section(page).getByText('Saved.').waitFor();
    }
    const editLink = (page: Page) => page.getByRole('link', { name: 'Edit', exact: true });
    const addItem = (page: Page) => page.getByRole('link', { name: 'Add item' });
    const card = (page: Page) => page.getByRole('region', { name: 'Restock' });

    it('defaults; Edit turned on live; Add items and Receive deliveries off; a stale save; read-only', async () => {
      const manager = await newPage();
      const { uid: managerUid, companyId } = await managerWithCompany(
        manager,
        site.url,
        `switches-${name}@example.com`,
        'Harbour Lights',
      );
      const at = (page: string, extra = '') =>
        `${site.url}/c/${page}/?company=${companyId}${extra}`;
      const itemPage = (id: string) => at('items/item', `&item=${id}`);
      await manager.goto(at('members'));
      const employee = await newPage();
      await inviteAndAccept(manager, employee, `switches-staff-${name}@example.com`, 'Sam Staff');
      await seedItems(companyId);

      // 1. The defaults: the employee adds an item with a minimum; no Edit on an item.
      await employee.goto(at('items'));
      await tap(addItem(employee).first());
      await employee.getByRole('heading', { level: 1, name: 'Add item' }).waitFor();
      await employee.getByLabel('Name', { exact: true }).fill('Cleaning swabs');
      await employee.getByLabel('Starting quantity').fill('5');
      await employee.getByLabel(/^Minimum/).fill('2');
      expect(await employee.getByRole('button', { name: 'Add custom field' }).count()).toBe(1);
      await tap(employee.getByRole('button', { name: 'Add item' }));
      await employee.getByRole('heading', { level: 1, name: 'Cleaning swabs' }).waitFor();
      await employee.goto(itemPage(INK));
      await employee.getByRole('heading', { level: 1, name: 'Cyan ink' }).waitFor();
      expect(await editLink(employee).count()).toBe(0);

      // 2. Settings: the section, all on but editing; the manager turns editing on.
      await manager.goto(at('settings'));
      await openSettingsTab(manager, 'Employees');
      await section(manager).waitFor();
      expect(await toggle(manager, 'Edit item details').isChecked()).toBe(false);
      expect(await toggle(manager, 'Add items').isChecked()).toBe(true);
      await checkAndShoot(manager, 'settings');
      await saveSwitches(manager, { 'Edit item details': true });

      // The employee's open item page gets Edit, without a reload.
      await editLink(employee).waitFor();
      await tap(editLink(employee));
      await employee.getByRole('heading', { level: 1, name: 'Edit item' }).waitFor();
      await employee.getByText('Only managers change the unit.').waitFor();
      expect(await employee.getByLabel('Decimals').count()).toBe(0);
      await checkAndShoot(employee, 'edit-employee');
      await employee.getByLabel('Name', { exact: true }).fill('Cyan ink 700 ml');
      await tap(employee.getByRole('button', { name: 'Save changes' }));
      await employee.getByRole('heading', { level: 1, name: 'Cyan ink 700 ml' }).waitFor();

      // Activity says what the manager did.
      await manager.goto(at('activity'));
      await manager.getByText(/let employees edit item details/).waitFor();

      // 3. An order on the toner, then Add items and Receive deliveries off.
      await manager.goto(itemPage(TONER));
      await tap(card(manager).getByRole('button', { name: 'Mark as ordered' }));
      const orderSheet = manager.getByRole('dialog', { name: /as ordered/ });
      await orderSheet.getByLabel('Expected arrival date').fill(ahead(3));
      await tap(orderSheet.getByRole('button', { name: 'Mark as ordered' }));
      await card(manager)
        .getByText(/^Arrives /)
        .waitFor();
      await manager.goto(at('settings'));
      await openSettingsTab(manager, 'Employees');
      await section(manager).waitFor();
      await saveSwitches(manager, { 'Add items': false, 'Receive deliveries': false });

      // Items: no Add item and no Duplicate for the employee.
      await employee.goto(at('items'));
      await employee.getByRole('list', { name: 'Items' }).waitFor();
      // At once (D-138): Add item never appears while the switches load, so there's nothing to wait for.
      expect(await addItem(employee).count()).toBe(0);
      // (Black toner is on order: its "⋯" had only Duplicate, so it has none now.)
      expect(
        await employee.getByRole('button', { name: 'More actions for Black toner' }).count(),
      ).toBe(0);
      await tap(employee.getByRole('button', { name: 'More actions for Cleaning swabs' }));
      await employee.getByRole('menuitem', { name: 'Report low stock' }).waitFor();
      expect(await employee.getByRole('menuitem', { name: 'Duplicate' }).count()).toBe(0);
      await employee.keyboard.press('Escape');
      await checkAndShoot(employee, 'items-no-add');

      // The order: no Receive delivery; the card and the Update dialog say who receives.
      await employee.goto(itemPage(TONER));
      await card(employee).getByText('A manager records deliveries in this company.').waitFor();
      expect(await card(employee).getByRole('button', { name: 'Receive delivery' }).count()).toBe(
        0,
      );
      await tap(employee.getByRole('button', { name: 'Update' }).first());
      const update = employee.getByRole('dialog', { name: 'Update stock' });
      await update
        .getByText(
          'This item is on order. If this is the delivery, tell a manager so they can receive it and close the order.',
        )
        .waitFor();
      await checkAndShoot(employee, 'update-on-order');
      await employee.keyboard.press('Escape');

      // The manager is never limited.
      await manager.goto(at('items'));
      await addItem(manager).first().waitFor();

      // 4. A stale save: the employee's Edit is open; the manager turns editing off; Save says so.
      await employee.goto(at('items/edit', `&item=${INK}`));
      await employee.getByRole('heading', { level: 1, name: 'Edit item' }).waitFor();
      await employee.getByLabel('Description').fill('Shelf 3');
      await manager.goto(at('settings'));
      await openSettingsTab(manager, 'Employees');
      await section(manager).waitFor();
      await saveSwitches(manager, { 'Edit item details': false });
      await tap(employee.getByRole('button', { name: 'Save changes' }));
      await employee.getByText('A manager has just turned this off for employees.').waitFor();

      // 5. Read-only: deactivated, the switches are off and Add item is shown off with why.
      await asAdmin(env, async (db) => {
        await updateDoc(doc(db, `companies/${companyId}`), {
          status: 'deactivated',
          deactivation: { by: managerUid, at: Timestamp.now() },
        });
      });
      await manager.goto(at('settings'));
      await openSettingsTab(manager, 'Employees');
      await section(manager).waitFor();
      // The page knows it is read-only once its notice shows.
      await manager
        .getByText(/^This company is deactivated/)
        .first()
        .waitFor();
      for (const label of [
        'Add items',
        'Edit item details',
        'Set the minimum',
        'Add custom fields',
        'Receive deliveries',
        // D-136: the sixth, off, with the page's reason.
        'See item costs',
      ]) {
        expect(await toggle(manager, label).isDisabled(), label).toBe(true);
      }
      expect(await section(manager).getByRole('button', { name: 'Save' }).count()).toBe(0);
      await checkAndShoot(manager, 'settings-deactivated');
      await employee.goto(at('items'));
      await employee
        .getByText(/This company is deactivated/)
        .first()
        .waitFor();
      expect(await employee.getByRole('button', { name: 'Add item' }).first().isDisabled()).toBe(
        true,
      );
    });
  },
);
