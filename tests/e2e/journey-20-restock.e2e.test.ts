import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { itemDocSchema, purchaseRequestDocSchema } from '@pilotbin/shared';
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
 * E2E journey 20: Restock's report screens (D-125, D-126), at 390 px (touch) and 1280 px, light
 * and dark. An employee reports low stock from the item page, an item row's "⋯" and the dashboard's
 * low-stock list; a second report is refused and points to the first; a follow-up is too soon,
 * then allowed; the reporter withdraws. The manager's bell counts the reports, the employee's has
 * no restock line. Ordered and overdue show their date (their actions are journey 21's). Read-only
 * and deactivated companies turn
 * every restock button off, with the reason.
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

const INK = 'inkAAAAAAAAAAAAAAAA1';
const TONER = 'tonerAAAAAAAAAAAAAA1';
const PAPER = 'paperAAAAAAAAAAAAAA1';
const GLUE = 'glueAAAAAAAAAAAAAAA1';

/** Low items for the three places; the glue is on order, for the read-only Ordered state. */
async function seedItems(companyId: string) {
  await asAdmin(env, async (db) => {
    for (const [id, name, quantity] of [
      [INK, 'Cyan ink', 2],
      [TONER, 'Black toner', 1],
      [PAPER, 'A4 paper', 3],
      [GLUE, 'Glue sticks', 1],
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

/** An order for the glue, seeded (journey 21 orders on screen): arriving, or `overdue`. */
async function seedOrder(companyId: string, managerUid: string, overdue: boolean) {
  const at = Timestamp.fromMillis(Date.now() - 2 * DAY);
  const overdueFrom = Timestamp.fromMillis(Date.now() + (overdue ? -DAY : 6 * DAY));
  const date = new Date(overdueFrom.toMillis() - DAY).toISOString().slice(0, 10);
  await asAdmin(env, async (db) => {
    await setDoc(
      doc(db, `companies/${companyId}/purchaseRequests/glueOrderAAAAAAAAAA1`),
      purchaseRequestDocSchema.parse({
        itemId: GLUE,
        itemName: 'Glue sticks',
        unit: 'box',
        precision: 0,
        status: 'ordered',
        requestedBy: managerUid,
        requestedByName: 'Morgan Manager',
        createdAt: at,
        followUpCount: 0,
        orderedBy: managerUid,
        orderedByName: 'Morgan Manager',
        orderedAt: at,
        orderedQuantity: 12,
        supplierId: 'supplierAAAAAAAAAAA1',
        supplierName: 'Northwind Office',
        expectedArrivalDate: date,
        overdueFrom,
        arrivalChangeCount: 0,
        receivedQuantity: 0,
        receiptCount: 0,
        updatedAt: at,
        version: 2,
      }),
    );
    await updateDoc(doc(db, `companies/${companyId}/items/${GLUE}`), {
      procurement: {
        state: 'ordered',
        requestId: 'glueOrderAAAAAAAAAA1',
        orderedAt: at,
        expectedArrivalDate: date,
        overdueFrom,
      },
    });
  });
}

describe.each(Object.entries(DEVICES))('journey 20 (restock, D-126) at %s', (name, device) => {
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
      await reviewShot(page, `restock-${label}-${width}-${colorScheme}`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
  }

  const tap = async (target: Locator) => {
    if (name === 'phone') await target.tap();
    else await target.click();
  };
  const card = (page: Page) => page.getByRole('region', { name: 'Restock' });
  const sheet = (page: Page) => page.getByRole('dialog', { name: /^Report low stock: / });
  const bell = (page: Page) => page.getByRole('banner').locator('[aria-label^="Notifications"]');
  /** A low-stock row's chips on the dashboard ("Low", then its restock state). */
  const lowChips = (page: Page, item: string) =>
    page
      .getByRole('list', { name: 'Low-stock items' })
      .getByRole('listitem')
      .filter({ hasText: item })
      // The Low/Out and restock chips (D-127 marks them; the row's quantity bar is rounded too).
      .locator('[data-chip]');

  it('report from three places, a second refused with a pointer, follow up, withdraw, the bell, read-only', async () => {
    const manager = await newPage();
    const { uid: managerUid, companyId } = await managerWithCompany(
      manager,
      site.url,
      `restock-${name}@example.com`,
      'Harbour Lights',
    );
    const at = (page: string, extra = '') => `${site.url}/c/${page}/?company=${companyId}${extra}`;
    const itemPage = (id: string) => at('items/item', `&item=${id}`);
    await manager.goto(at('members'));
    const employee = await newPage();
    await inviteAndAccept(manager, employee, `restock-staff-${name}@example.com`, 'Sam Staff');
    await seedItems(companyId);
    await seedOrder(companyId, managerUid, false);
    // The manager opens Items now, before anything is reported: this list goes stale (step 4).
    await manager.goto(at('items'));
    await manager.getByRole('list', { name: 'Items' }).getByText('Black toner').waitFor();

    // 1. The item page: nothing open, Report low stock; "How many to order" starts empty (D-137).
    await employee.goto(itemPage(INK));
    await card(employee).getByText('Not reported.', { exact: false }).waitFor();
    await checkAndShoot(employee, 'card-none');
    await tap(card(employee).getByRole('button', { name: 'Report low stock' }));
    await sheet(employee).waitFor();
    expect(await sheet(employee).getByLabel('How many to order (optional)').inputValue()).toBe('');
    await sheet(employee).getByLabel('How many to order (optional)').fill('8');
    await sheet(employee).getByLabel('Note (optional)').fill('Last box on the shelf.');
    await sheet(employee).getByText('22/200').waitFor();
    await sheet(employee).getByText('Everyone in the company can read this.').waitFor();
    await checkAndShoot(employee, 'sheet');
    await tap(sheet(employee).getByRole('button', { name: 'Report' }));
    await card(employee)
      .getByText(/^Reported by Sam Staff, /)
      .waitFor();
    await card(employee).getByText('Last box on the shelf.').waitFor();
    // Follow up is too soon: off, saying from when.
    const followUp = card(employee).getByRole('button', { name: 'Follow up' });
    expect(await followUp.isDisabled()).toBe(true);
    await card(employee)
      .getByText(/^You can follow up from /)
      .waitFor();
    await checkAndShoot(employee, 'card-reported-too-soon');

    // 2. An item row's "⋯" on Items (every member): Report low stock for the toner.
    await employee.goto(at('items'));
    const items = employee.getByRole('list', { name: 'Items' });
    await items.getByText('Reported').locator('visible=true').first().waitFor();
    await tap(items.getByRole('button', { name: 'More actions for Black toner' }));
    await employee.getByRole('menu').waitFor();
    await checkAndShoot(employee, 'row-menu');
    await tap(employee.getByRole('menuitem', { name: 'Report low stock' }));
    await tap(sheet(employee).getByRole('button', { name: 'Report' }));
    await employee.getByText('Reported “Black toner”. The managers can see it now.').waitFor();
    await checkAndShoot(employee, 'items-badges');

    // 3. The dashboard's low-stock list: "⋯" beside Update, Report low stock for the paper.
    await employee.goto(at('dashboard'));
    const low = employee.getByRole('list', { name: 'Low-stock items' });
    await tap(low.getByRole('button', { name: 'More actions for A4 paper' }));
    await employee.getByRole('menu').waitFor();
    await checkAndShoot(employee, 'dashboard-menu');
    await tap(employee.getByRole('menuitem', { name: 'Report low stock' }));
    await tap(sheet(employee).getByRole('button', { name: 'Report' }));
    await employee.getByText('Reported “A4 paper”. The managers can see it now.').waitFor();
    // No Restock section (owner); each low row shows its state beside "Low", the same size.
    expect(await employee.getByRole('region', { name: 'Restock' }).count()).toBe(0);
    await lowChips(employee, 'A4 paper').filter({ hasText: 'Reported' }).waitFor();
    expect(await lowChips(employee, 'A4 paper').allInnerTexts()).toEqual(['Low', 'Reported']);
    expect(await lowChips(employee, 'Glue sticks').allInnerTexts()).toEqual(['Low', 'On order']);
    const [lowBox, stateBox] = await Promise.all(
      [0, 1].map((i) => lowChips(employee, 'A4 paper').nth(i).boundingBox()),
    );
    expect(Math.abs((lowBox?.height ?? 0) - (stateBox?.height ?? -9))).toBeLessThanOrEqual(1);
    await checkAndShoot(employee, 'dashboard');
    // The employee's bell has no restock line (and nothing else to do): no bell.
    expect(await bell(employee).count()).toBe(0);

    // 4. A second report is refused and points to the first: the manager's list, loaded before
    //    the toner was reported, still offers Report low stock.
    const rows = manager.getByRole('list', { name: 'Items' });
    await tap(rows.getByRole('button', { name: 'More actions for Black toner' }));
    await tap(manager.getByRole('menuitem', { name: 'Report low stock' }));
    await tap(sheet(manager).getByRole('button', { name: 'Report' }));
    await manager.getByText('“Black toner” already has a low-stock report.').waitFor();
    await checkAndShoot(manager, 'second-refused');
    await tap(manager.getByRole('link', { name: 'See the report' }));
    await card(manager)
      .getByText(/^Reported by Sam Staff, /)
      .waitFor();
    // 5. The manager's bell: "3 low-stock reports".
    await manager.goto(at('catalog'));
    const bossBell = bell(manager);
    await bossBell.waitFor();
    expect(await bossBell.getAttribute('aria-label')).toBe('Notifications, 3 low-stock reports');
    await checkAndShoot(manager, 'bell-manager');

    // 6. Follow up, once allowed: the report is two days old (moved back).
    const inkReport = await asAdminFind(companyId, INK);
    await asAdmin(env, async (db) => {
      await updateDoc(doc(db, `companies/${companyId}/purchaseRequests/${inkReport}`), {
        createdAt: Timestamp.fromMillis(Date.now() - 2 * DAY),
      });
    });
    await employee.goto(itemPage(INK));
    const allowed = card(employee).getByRole('button', { name: 'Follow up' });
    await allowed.waitFor();
    expect(await allowed.isDisabled()).toBe(false);
    await tap(allowed);
    await card(employee).getByText('Follow-up sent to the managers.').waitFor();
    await card(employee)
      .getByText(/^Followed up once, last /)
      .waitFor();
    await checkAndShoot(employee, 'card-followed-up');

    // 7. The reporter withdraws it.
    await tap(card(employee).getByRole('button', { name: 'Withdraw report' }));
    const confirm = employee.getByRole('dialog', { name: 'Withdraw this report?' });
    await tap(confirm.getByRole('button', { name: 'Withdraw' }));
    await card(employee).getByText('Report withdrawn.').waitFor();
    await card(employee).getByRole('button', { name: 'Report low stock' }).waitFor();

    // 8. Ordered and Overdue: the date (the order actions are journey 21's).
    await employee.goto(itemPage(GLUE));
    await card(employee)
      .getByText(/^Arrives /)
      .waitFor();
    await card(employee).getByText('From Northwind Office').waitFor();
    await checkAndShoot(employee, 'card-ordered');
    await seedOrder(companyId, managerUid, true);
    await employee.reload();
    await card(employee)
      .getByText(/^Was due /)
      .waitFor();
    await card(employee)
      .getByText(/^Overdue · was due /)
      .waitFor();
    await checkAndShoot(employee, 'card-overdue');
    await employee.goto(at('dashboard'));
    await lowChips(employee, 'Glue sticks').filter({ hasText: 'Overdue' }).waitFor();
    expect(await lowChips(employee, 'Glue sticks').allInnerTexts()).toEqual(['Low', 'Overdue']);
    await checkAndShoot(employee, 'dashboard-overdue');
    await manager.goto(at('catalog'));
    await bell(manager).waitFor();
    expect(await bell(manager).getAttribute('aria-label')).toBe(
      'Notifications, 2 low-stock reports, 1 order overdue',
    );

    // 9. Read-only (trial ended), then deactivated: every restock button off, with why.
    await asAdmin(env, async (db) => {
      await updateDoc(doc(db, `companies/${companyId}/billing/subscription`), {
        status: 'trial_expired',
        trialEndsAt: Timestamp.fromMillis(Date.now() - DAY),
      });
    });
    await employee.goto(itemPage(INK));
    const off = card(employee).getByRole('button', { name: 'Report low stock' });
    await card(employee).getByText('Your trial has ended, so restocking is turned off.').waitFor();
    expect(await off.isDisabled()).toBe(true);
    await checkAndShoot(employee, 'read-only');
    await asAdmin(env, async (db) => {
      await updateDoc(doc(db, `companies/${companyId}/billing/subscription`), {
        status: 'trialing',
        trialEndsAt: Timestamp.fromMillis(Date.now() + 10 * DAY),
      });
      await updateDoc(doc(db, `companies/${companyId}`), {
        status: 'deactivated',
        deactivation: { by: managerUid, at: Timestamp.now() },
      });
    });
    await manager.goto(itemPage(INK));
    await card(manager)
      .getByText('This company is deactivated, so restocking is turned off.')
      .waitFor();
    expect(await card(manager).getByRole('button', { name: 'Report low stock' }).isDisabled()).toBe(
      true,
    );
    await checkAndShoot(manager, 'deactivated');
  });

  /** The report on an item (the journey's own company). */
  async function asAdminFind(companyId: string, itemId: string): Promise<string> {
    let found = '';
    await asAdmin(env, async (db) => {
      const all = await getDocs(collection(db, `companies/${companyId}/purchaseRequests`));
      found =
        all.docs.find((d) => d.get('itemId') === itemId && d.get('status') === 'pending')?.id ?? '';
    });
    return found;
  }
});
