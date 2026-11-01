import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { itemDocSchema } from '@pilotbin/shared';
import { collection, doc, getDocs, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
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
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 21: Restock's manager and receiving screens (D-125, D-128), at 390 px (touch) and
 * 1280 px, light and dark, end to end: an employee reports two items and follows one up; the
 * manager's bell opens Items → Restock on Reported; the manager selects both and marks them
 * ordered as one order; the employee receives part of one from the On order tab, then the rest
 * through the item page's Update dialog ("Is this the order arriving?", nothing preselected); it
 * moves to Closed. The manager changes the other's arrival date and cancels it. Employees never
 * get the order actions. A deactivated company turns every action off, with the reason.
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

const INK = 'inkAAAAAAAAAAAAAAAA2';
const TONER = 'tonerAAAAAAAAAAAAAA2';

async function seedItems(companyId: string) {
  await asAdmin(env, async (db) => {
    for (const [id, name, quantity] of [
      [INK, 'Cyan ink', 2],
      [TONER, 'Black toner', 1],
    ] as const) {
      await setDoc(
        doc(db, `companies/${companyId}/items/${id}`),
        itemDocSchema.parse({
          ...itemDoc({ name, quantity, minQuantity: 4 }),
          unit: 'box',
          reorderTarget: 10,
        }),
      );
    }
  });
}

/** A date key a few days ahead: inside the range in any zone the company might have. */
const ahead = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

describe.each(Object.entries(DEVICES))(
  'journey 21 (restock orders, D-128) at %s',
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
        await reviewShot(page, `orders-${label}-${width}-${colorScheme}`);
      }
      await page.emulateMedia({ colorScheme: 'light' });
    }

    const tap = async (target: Locator) => {
      if (name === 'phone') await target.tap();
      else await target.click();
    };
    const card = (page: Page) => page.getByRole('region', { name: 'Restock' });
    const bell = (page: Page) => page.getByRole('banner').locator('[aria-label^="Notifications"]');
    const list = (page: Page, tab: string) => page.getByRole('list', { name: tab, exact: true });
    const row = (page: Page, tab: string, item: string) =>
      list(page, tab).getByRole('listitem').filter({ hasText: item });

    it('report → follow up → order → partial delivery → complete delivery; date change, cancel, read-only', async () => {
      const manager = await newPage();
      const { uid: managerUid, companyId } = await managerWithCompany(
        manager,
        site.url,
        `orders-${name}@example.com`,
        'Harbour Lights',
      );
      const at = (page: string, extra = '') =>
        `${site.url}/c/${page}/?company=${companyId}${extra}`;
      const itemPage = (id: string) => at('items/item', `&item=${id}`);
      await manager.goto(at('members'));
      const employee = await newPage();
      await inviteAndAccept(manager, employee, `orders-staff-${name}@example.com`, 'Sam Staff');
      await seedItems(companyId);

      // 1. Report: the employee reports both from their item pages.
      for (const id of [INK, TONER]) {
        await employee.goto(itemPage(id));
        await tap(card(employee).getByRole('button', { name: 'Report low stock' }));
        await tap(
          employee
            .getByRole('dialog', { name: /^Report low stock: / })
            .getByRole('button', { name: 'Report' }),
        );
        await card(employee)
          .getByText(/^Reported by Sam Staff, /)
          .waitFor();
      }
      // Employees get no order actions on the card.
      expect(await card(employee).getByRole('button', { name: 'Mark as ordered' }).count()).toBe(0);
      expect(await card(employee).getByRole('button', { name: 'Don’t order' }).count()).toBe(0);

      // 2. Follow up, once allowed (the report moved two days back).
      await asAdmin(env, async (db) => {
        const all = await getDocs(collection(db, `companies/${companyId}/purchaseRequests`));
        const ink = all.docs.find((d) => d.get('itemId') === INK);
        if (ink !== undefined) {
          await updateDoc(ink.ref, { createdAt: Timestamp.fromMillis(Date.now() - 2 * DAY) });
        }
      });
      await employee.goto(itemPage(INK));
      await tap(card(employee).getByRole('button', { name: 'Follow up' }));
      await card(employee).getByText('Follow-up sent to the managers.').waitFor();

      // 3. The manager's bell: one kind, a link straight to Items → Restock, Reported.
      await manager.goto(at('catalog'));
      await bell(manager).waitFor();
      expect(await bell(manager).getAttribute('aria-label')).toBe(
        'Notifications, 2 low-stock reports',
      );
      await tap(bell(manager));
      await manager.waitForURL(/\/c\/items\/restock\/\?tab=reported&company=/);
      await row(manager, 'Reported', 'Cyan ink').waitFor();
      await row(manager, 'Reported', 'Cyan ink')
        .getByText(/^Followed up once, last /)
        .waitFor();
      const tabs = manager.getByRole('navigation', { name: 'Restock lists' });
      expect(await tabs.getByRole('link', { name: /^Reported/ }).innerText()).toMatch(
        /Reported\s*2/,
      );
      await checkAndShoot(manager, 'reported');

      // The employee sees the same list, with no select mode.
      await employee.goto(at('items/restock'));
      await row(employee, 'Reported', 'Black toner').waitFor();
      await employee.getByText('Managers mark reports as ordered.').waitFor();
      expect(await employee.getByRole('button', { name: 'Select to order' }).count()).toBe(0);
      await checkAndShoot(employee, 'reported-employee');

      // 4. Order: the manager selects both, and marks them ordered as one order.
      await tap(manager.getByRole('button', { name: 'Select to order' }));
      await tap(manager.getByRole('checkbox', { name: 'Select Cyan ink' }));
      await tap(manager.getByRole('checkbox', { name: 'Select Black toner' }));
      const bar = manager.getByRole('region', { name: 'Selected reports' });
      await bar.getByText('2 selected').waitFor();
      await checkAndShoot(manager, 'selecting');
      await tap(bar.getByRole('button', { name: 'Mark as ordered' }));
      const orderSheet = manager.getByRole('dialog', { name: 'Mark 2 items as ordered' });
      await orderSheet.waitFor();
      // Nothing chosen: the date is required.
      await tap(orderSheet.getByRole('button', { name: 'Mark as ordered' }));
      await orderSheet.getByText('Choose the arrival date.').waitFor();
      await orderSheet.getByLabel('Expected arrival date').fill(ahead(3));
      await orderSheet.getByLabel('How many of “Cyan ink” (optional)').fill('8');
      await checkAndShoot(manager, 'mark-ordered-sheet');
      await tap(orderSheet.getByRole('button', { name: 'Mark as ordered' }));
      await manager.getByText('Marked 2 items as ordered.').waitFor();

      // 5. On order: both, soonest first, for every member.
      await tap(tabs.getByRole('link', { name: /^On order/ }));
      await manager.waitForURL(/tab=on-order/);
      await row(manager, 'On order', 'Cyan ink')
        .getByText(/^Ordered · /)
        .waitFor();
      await row(manager, 'On order', 'Cyan ink').getByText('Ordered: 8 box').waitFor();
      await checkAndShoot(manager, 'on-order');

      // 6. A partial delivery: the employee, from the On order tab.
      await employee.goto(at('items/restock', '&tab=on-order'));
      const inkRow = row(employee, 'On order', 'Cyan ink');
      await tap(inkRow.getByRole('button', { name: 'Receive delivery: Cyan ink' }));
      const receive = employee.getByRole('dialog', { name: 'Receive delivery: “Cyan ink”' });
      expect(await receive.getByLabel('Quantity received').inputValue()).toBe('8');
      await receive
        .getByText('A delivery can’t be corrected afterwards, so make sure the quantity is right.')
        .waitFor();
      await receive.getByLabel('Quantity received').fill('3');
      await tap(receive.getByRole('radio', { name: 'No, more is coming' }));
      await checkAndShoot(employee, 'receive-sheet');
      await tap(receive.getByRole('button', { name: 'Save delivery' }));
      await employee.getByText('Received 3 box. More is coming.').waitFor();
      await inkRow.getByText('3 of 8 box received').waitFor();
      // Employees can't change the date or cancel.
      expect(await employee.getByRole('button', { name: /^More actions for / }).count()).toBe(0);

      // 7. The rest through Update: "Is this the order arriving?", nothing preselected.
      await employee.goto(itemPage(INK));
      await card(employee).getByText('Received so far: 3 box').waitFor();
      await card(employee)
        .getByText(/Ordered with 1 other item$/)
        .waitFor();
      await checkAndShoot(employee, 'card-ordered');
      await tap(employee.getByRole('button', { name: 'Update', exact: true }));
      const update = employee.getByRole('dialog', { name: 'Update stock' });
      await update.getByLabel('Quantity').fill('10');
      const arriving = update.getByRole('group', { name: 'Is this the order arriving?' });
      await arriving.waitFor();
      for (const radio of await arriving.getByRole('radio').all()) {
        expect(await radio.isChecked()).toBe(false);
      }
      expect(await update.getByRole('button', { name: 'Save' }).isDisabled()).toBe(true);
      await checkAndShoot(employee, 'update-arriving');
      await tap(arriving.getByRole('radio', { name: 'Yes, record it as the delivery' }));
      // 3 + 5 reaches the 8 ordered: complete by default.
      expect(
        await update.getByRole('radio', { name: 'Yes, everything has arrived' }).isChecked(),
      ).toBe(true);
      await checkAndShoot(employee, 'update-delivery');
      await tap(update.getByRole('button', { name: 'Save delivery' }));
      await employee.getByText('Received 5 box. The order is complete.').waitFor();
      await card(employee).getByRole('button', { name: 'Report low stock' }).waitFor();

      // 8. Closed: received, newest first.
      await employee.goto(at('items/restock', '&tab=closed'));
      await row(employee, 'Closed', 'Cyan ink')
        .getByText(/^Received /)
        .waitFor();
      await checkAndShoot(employee, 'closed');

      // 9. The manager changes the toner's arrival date, then cancels it.
      await manager.goto(at('items/restock', '&tab=on-order'));
      await tap(manager.getByRole('button', { name: 'More actions for Black toner' }));
      await tap(manager.getByRole('menuitem', { name: 'Change arrival date' }));
      const arrival = manager.getByRole('dialog', { name: 'Change arrival date: “Black toner”' });
      await arrival.getByText('This date can change 10 more times.').waitFor();
      await arrival.getByLabel('Expected arrival date').fill(ahead(6));
      // A date only (D-137): there is no time to set.
      expect(await arrival.getByLabel(/Time/).count()).toBe(0);
      await checkAndShoot(manager, 'arrival-sheet');
      await tap(arrival.getByRole('button', { name: 'Change arrival date' }));
      await manager.getByText('Arrival date changed.').waitFor();
      await tap(manager.getByRole('button', { name: 'More actions for Black toner' }));
      await tap(manager.getByRole('menuitem', { name: 'Cancel order' }));
      const cancel = manager.getByRole('dialog', { name: 'Cancel the order for “Black toner”?' });
      await cancel.getByText('The order closes. What has arrived so far stays in stock.').waitFor();
      await checkAndShoot(manager, 'cancel-sheet');
      await tap(cancel.getByRole('button', { name: 'Cancel order' }));
      await manager.getByText('Order cancelled.').waitFor();
      await manager.getByText('Nothing is on order.').waitFor();

      // 10. Activity says it in Restock's words.
      await manager.goto(at('activity'));
      // The lines in the list's order (newest report first).
      await manager.getByText(/ordered 2 items \(Black toner, Cyan ink\), arriving /).waitFor();
      await manager.getByText(/received 5 box of “Cyan ink”, and the order is complete/).waitFor();
      await manager.getByText(/received 3 box of “Cyan ink”$/).waitFor();
      await manager.getByText(/cancelled the order for “Black toner”/).waitFor();
      await checkAndShoot(manager, 'activity');

      // 10b. The item's History (D-137): its restock steps, for every member, in Restock's words,
      // the date only, and never a note (the report holds one here; History must not show it).
      await asAdmin(env, async (db) => {
        const all = await getDocs(collection(db, `companies/${companyId}/purchaseRequests`));
        const toner = all.docs.find((d) => d.get('itemId') === TONER);
        if (toner !== undefined) await updateDoc(toner.ref, { note: 'Behind the blue door.' });
      });
      await employee.goto(itemPage(TONER));
      const history = employee.getByRole('region', { name: 'History' });
      await tap(history.getByRole('button', { name: 'Restock', exact: true }));
      await history.getByText(/cancelled the order/).waitFor();
      await history.getByText(/changed the arrival date to /).waitFor();
      await history.getByText(/marked it as ordered/).waitFor();
      await history.getByText(/reported low stock/).waitFor();
      expect(await employee.getByText('Behind the blue door.').count()).toBe(0);
      expect(await history.getByText(/request|confirm|check/i).count()).toBe(0);
      await checkAndShoot(employee, 'history-restock');

      // 11. Deactivated: every action off, with the reason.
      await employee.goto(itemPage(TONER));
      await tap(card(employee).getByRole('button', { name: 'Report low stock' }));
      await tap(
        employee
          .getByRole('dialog', { name: /^Report low stock: / })
          .getByRole('button', { name: 'Report' }),
      );
      await card(employee)
        .getByText(/^Reported by Sam Staff, /)
        .waitFor();
      await asAdmin(env, async (db) => {
        await updateDoc(doc(db, `companies/${companyId}`), {
          status: 'deactivated',
          deactivation: { by: managerUid, at: Timestamp.now() },
        });
      });
      await manager.goto(at('items/restock'));
      await manager
        .getByText('This company is deactivated, so restocking is turned off.')
        .waitFor();
      expect(await manager.getByRole('button', { name: 'Select to order' }).isDisabled()).toBe(
        true,
      );
      await checkAndShoot(manager, 'deactivated');
    });
  },
);
