import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { confirmRequestDocSchema } from '@pilotbin/shared';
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
  closeItemFilters,
  inviteAndAccept,
  itemFilters,
  managerWithCompany,
  pageWidths,
  reviewShot,
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 16: the dashboard (D-116; laid out in D-195), at 390 px (touch) and 1280 px, light
 * and dark. A new company's zeros and "No items yet"; then the counts (archived items in none),
 * each card opening its Items list with the same number of rows; loading; one failed card with Try
 * again; the manager's cost cards and an employee's view without them; a change said politely
 * after a re-read. Every card is at least 44 px tall; nothing scrolls sideways. (The cost cards'
 * numbers: journey 25.)
 */
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false },
} as const;
const DAY = 86_400_000;
const OK = 'dashOkAAAAAAAAAAAAA1';
const REQUEST = 'dashRequestAAAAAAAA1';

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

/** 4 active (1 fine, 1 low, 2 out: one with a minimum, one without), 1 archived and low. */
async function seed(companyId: string, managerUid: string) {
  const base = `companies/${companyId}`;
  const at = Timestamp.fromMillis(Date.now() - DAY);
  await asAdmin(env, async (db) => {
    await setDoc(
      doc(db, `${base}/items/${OK}`),
      itemDoc({ name: 'Brush', quantity: 9, minQuantity: 2 }),
    );
    await setDoc(
      doc(db, `${base}/items/dashLowAAAAAAAAAAAA1`),
      itemDoc({ name: 'Cyan ink', quantity: 2, minQuantity: 5 }),
    );
    await setDoc(
      doc(db, `${base}/items/dashOutMinAAAAAAAAA1`),
      itemDoc({ name: 'Black ink', quantity: 0, minQuantity: 3 }),
    );
    await setDoc(
      doc(db, `${base}/items/dashOutAAAAAAAAAAAA1`),
      itemDoc({ name: 'Tape', quantity: 0 }),
    );
    await setDoc(
      doc(db, `${base}/items/dashOldAAAAAAAAAAAA1`),
      itemDoc({ name: 'Old toner', quantity: 1, minQuantity: 5, status: 'archived' }),
    );
    await setDoc(
      doc(db, `${base}/confirmRequests/${REQUEST}`),
      confirmRequestDocSchema.parse({
        message: 'Shelf count before Friday, please.',
        scope: { kind: 'items' },
        itemCount: 2,
        remaining: 2,
        status: 'open',
        dueAt: Timestamp.fromMillis(Date.now() + 3 * DAY),
        createdBy: managerUid,
        createdByName: 'Morgan Manager',
        createdAt: at,
        updatedAt: at,
        audience: { kind: 'everyone' },
        audienceKeys: ['everyone'],
        confirmRequestId: REQUEST,
      }),
    );
  });
}

describe.each(Object.entries(DEVICES))(
  'journey 16 (the dashboard, D-116) at %s',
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

    /** No sideways scroll, no axe violation, and the review shots in light and dark. */
    async function checkAndShoot(page: Page, label: string) {
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme });
        const [scrollWidth, clientWidth] = await pageWidths(page);
        expect(scrollWidth, label).toBe(clientWidth);
        expect(await axeViolations(page), label).toEqual([]);
        await reviewShot(page, `dashboard-${label}-${width}-${colorScheme}`);
      }
      await page.emulateMedia({ colorScheme: 'light' });
    }

    /** The overview card's words, one space apart (D-148: nothing but its heading and counts). */
    const stockText = async (page: Page) =>
      (await page.getByRole('region', { name: 'Stock', exact: true }).innerText())
        .replace(/\s+/g, ' ')
        .trim();

    const tap = async (target: Locator) => {
      if (name === 'phone') await target.tap();
      else await target.click();
    };
    const card = (page: Page, accessibleName: string | RegExp) =>
      page.getByRole('link', { name: accessibleName, exact: typeof accessibleName === 'string' });
    const height = async (target: Locator) => (await target.boundingBox())?.height ?? 0;

    it('a manager and an employee read the counts; each card opens its list', async () => {
      const manager = await newPage();
      const { uid, companyId } = await managerWithCompany(
        manager,
        site.url,
        `dash-${name}@example.com`,
        'Harbour Lights',
      );
      const dashboard = `${site.url}/c/dashboard/?company=${companyId}`;
      // The employee joins first: every full page load asks for the entitlement, and the many
      // loads below would meet the per-user rate limit before an invite.
      await manager.goto(`${site.url}/c/members/?company=${companyId}`);
      const employee = await newPage();
      await inviteAndAccept(manager, employee, `dash-staff-${name}@example.com`, 'Sam Staff');

      // A new company: zeros, and "No items yet" with Add item.
      await manager.goto(dashboard);
      await card(manager, '0 Active items').waitFor();
      await manager.getByText('No items yet.').waitFor();
      // Recent activity's empty state (D-117); the manager's cost cards, with nothing yet (D-195).
      await manager.getByText('No stock changes yet.').waitFor();
      await manager
        .getByRole('region', { name: 'Material costs' })
        .getByText(/^No material costs in this period\./)
        .waitFor();
      // No To do and no Running low (D-195). The overview card has no "N things need you" or
      // "All caught up" line (D-148): only its heading and the four counts (D-208).
      expect(await manager.getByRole('heading', { name: 'To do' }).count()).toBe(0);
      expect(await manager.getByRole('heading', { name: 'Running low' }).count()).toBe(0);
      expect(await stockText(manager)).toBe(
        'Today Stock 0 Active items 0 Low-stock items 0 Out-of-stock items 0 Incoming items',
      );
      await checkAndShoot(manager, 'empty');

      await seed(companyId, uid);
      await manager.reload();
      const active = card(manager, '4 Active items');
      await active.waitFor();
      // Black ink is at 0 with a minimum: it counts only as out of stock (D-121).
      for (const label of ['1 Low-stock item', '2 Out-of-stock items']) {
        await card(manager, label).waitFor();
      }
      expect(await manager.getByText('No items yet.').count()).toBe(0);
      expect(await height(active)).toBeGreaterThanOrEqual(44);
      // The overview card (D-127, D-208): the four counts two by two on a phone, side by side
      // on desktop.
      const boxes = await Promise.all(
        ['4 Active items', '1 Low-stock item', '2 Out-of-stock items', '0 Incoming items'].map(
          async (label) =>
            (await card(manager, label).boundingBox()) ?? { x: 0, y: 0, width: 0, height: 1 },
        ),
      );
      for (const box of boxes) expect(box.height).toBeGreaterThanOrEqual(44);
      const rows = boxes.map((box) => Math.round(box.y));
      if (name === 'phone') {
        expect(rows[0]).toBe(rows[1]);
        expect(rows[2]).toBe(rows[3]);
        expect(rows[2]).toBeGreaterThan(rows[0] ?? 0);
      } else {
        expect(new Set(rows).size).toBe(1);
      }
      expect(await stockText(manager)).toBe(
        'Today Stock 4 Active items 1 Low-stock item 2 Out-of-stock items 0 Incoming items',
      );
      // No empty middle where the line was (D-148): the counts sit just under the heading row
      // (gap-6 and the divider's pt-4: 40 px), on the phone and on desktop.
      const pill = (await manager
        .getByRole('region', { name: 'Stock', exact: true })
        .getByText('Today')
        .boundingBox()) ?? { y: 0, height: 0 };
      const first = boxes[0] ?? { y: 0 };
      expect(first.y - (pill.y + pill.height)).toBeLessThanOrEqual(48);
      // D-195: the sections in order, one column on a phone; two from the same top on desktop.
      expect(await manager.getByRole('heading', { level: 2 }).allInnerTexts()).toEqual([
        'Stock',
        'Material costs',
        'Top items by cost',
        'Recent activity',
      ]);
      const top = async (region: string) =>
        Math.round(
          (await manager.getByRole('region', { name: region, exact: true }).boundingBox())?.y ?? 0,
        );
      if (name === 'desktop') expect(await top('Recent activity')).toBe(await top('Stock'));
      else expect(await top('Recent activity')).toBeGreaterThan(await top('Top items by cost'));
      await manager.getByRole('link', { name: 'See all in Activity' }).waitFor();
      await checkAndShoot(manager, 'manager');
      // At 320 px, the narrowest phone: nothing spills out of a count, nothing scrolls sideways.
      if (name === 'phone') {
        await manager.setViewportSize({ width: 320, height: 640 });
        const [scrollWidth, clientWidth] = await pageWidths(manager);
        expect(scrollWidth).toBe(clientWidth);
        const stock = manager.getByRole('region', { name: 'Stock', exact: true }).getByRole('link');
        for (const target of await stock.all()) {
          const fits = await target.evaluate((el) => {
            const e = el as unknown as {
              scrollWidth: number;
              clientWidth: number;
              scrollHeight: number;
              clientHeight: number;
            };
            return [e.scrollWidth <= e.clientWidth, e.scrollHeight <= e.clientHeight];
          });
          expect(fits).toEqual([true, true]);
        }
        await reviewShot(manager, 'dashboard-manager-320-light');
        // A wide font (Verdana here; Linux CI has none and falls back to DejaVu Sans): the counts
        // still sit two by two (D-208) and nothing scrolls sideways at 390 and 320 px.
        const font = await manager.addStyleTag({
          content: 'html, body { font-family: Verdana, "DejaVu Sans", sans-serif !important; }',
        });
        for (const width of [390, 320]) {
          await manager.setViewportSize({ width, height: 640 });
          const [wide, client] = await pageWidths(manager);
          expect(wide, `${String(width)} px`).toBe(client);
          const rows = new Set<number>();
          for (const target of await stock.all()) {
            const box = (await target.boundingBox()) ?? { y: 0 };
            rows.add(Math.round(box.y));
            const fits = await target.evaluate((el) => {
              const e = el as unknown as { scrollWidth: number; clientWidth: number };
              return e.scrollWidth <= e.clientWidth;
            });
            expect(fits, `${String(width)} px`).toBe(true);
          }
          expect(rows.size, `${String(width)} px`).toBe(2);
        }
        await reviewShot(manager, 'dashboard-manager-wide-font-light');
        await font.evaluate((el) => {
          (el as unknown as { remove: () => void }).remove();
        });
        await manager.setViewportSize(device.viewport);
      }

      // A stock change on the item page (Update moved off Home in D-195): recent activity shows it.
      await manager.goto(
        `${site.url}/c/items/item/?item=dashLowAAAAAAAAAAAA1&company=${companyId}`,
      );
      await tap(manager.getByRole('button', { name: 'Update', exact: true }));
      const dialog = manager.getByRole('dialog', { name: 'Update stock' });
      await dialog.waitFor();
      await tap(dialog.getByRole('button', { name: 'One less' }));
      await tap(dialog.getByRole('button', { name: 'Save' }));
      await manager.getByRole('status').filter({ hasText: 'Now 1 each' }).waitFor();
      await manager.goto(dashboard);
      const recent = manager.getByRole('group', { name: 'Recent stock changes' });
      await recent.getByText('Morgan Manager used 1 each of “Cyan ink”').waitFor();
      expect(await recent.getByRole('link').first().getAttribute('href')).toContain(
        'item=dashLowAAAAAAAAAAAA1',
      );

      // Each card opens its list. The Items Low stock list shows out-of-stock items too (Black
      // ink, marked Out), as the dashboard's list does: 2 rows for the card's 1 (D-121).
      await tap(card(manager, '1 Low-stock item'));
      await manager.waitForURL(/\/c\/items\/\?show=low&/);
      await manager.getByText('2 items shown').waitFor();
      await manager.goBack();
      await tap(card(manager, '2 Out-of-stock items'));
      await manager.waitForURL(/\/c\/items\/\?show=out&/);
      await manager.getByText('2 items shown').waitFor();
      // On phones Show is in the Filters sheet (D-184), whose button counts it.
      expect(
        await (
          await itemFilters(manager)
        )
          .getByRole('button', { name: 'Out of stock' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      await closeItemFilters(manager);
      await checkAndShoot(manager, 'out-list');
      await manager.goBack();

      // Loading: the aggregations held back.
      await manager.route('**/*:runAggregationQuery*', () => undefined);
      await manager.goto(dashboard);
      await card(manager, 'Loading Active items').waitFor();
      await checkAndShoot(manager, 'loading');
      await manager.unrouteAll({ behavior: 'ignoreErrors' });

      // One failed card: the low-stock count can't be read. The others still show.
      await manager.route('**/*:runAggregationQuery*', async (route) => {
        if ((route.request().postData() ?? '').includes('lowStock')) await route.abort('failed');
        else await route.fallback();
      });
      await manager.goto(dashboard);
      const retry = manager.getByRole('button', { name: 'Try again (Low-stock items)' });
      await retry.waitFor();
      expect(await manager.getByText("Couldn't load").count()).toBe(1);
      await card(manager, '4 Active items').waitFor();
      expect(await height(retry)).toBeGreaterThanOrEqual(44);
      await checkAndShoot(manager, 'failed');
      await manager.unrouteAll({ behavior: 'ignoreErrors' });
      await tap(retry);
      await card(manager, '1 Low-stock item').waitFor();

      // An employee: the counts and recent activity; nothing of costs (D-195).
      await employee.goto(dashboard);
      await card(employee, '4 Active items').waitFor();
      expect(await employee.getByRole('region', { name: 'Material costs' }).count()).toBe(0);
      expect(await employee.getByRole('region', { name: 'Top items by cost' }).count()).toBe(0);
      // Recent activity with the manager's name from the movement; no See all for employees.
      await employee
        .getByRole('group', { name: 'Recent stock changes' })
        .getByText('Morgan Manager used 1 each of “Cyan ink”')
        .waitFor();
      expect(await employee.getByRole('link', { name: 'See all in Activity' }).count()).toBe(0);
      // No other message; the trial banner shows for the whole trial (owner, 2026-11-18).
      expect(await employee.getByRole('status').filter({ hasText: 'Free trial' }).count()).toBe(1);
      expect(
        await employee
          .getByRole('status')
          .filter({ hasText: /\S/ })
          .filter({ hasNotText: 'Free trial' })
          .count(),
      ).toBe(0);
      await checkAndShoot(employee, 'employee');

      // The navigation (D-117, D-204): Home first and current. On phones a manager's bar holds
      // Home, Items, Scan, Activity and Tools; Tools opens the four tools. Settings, Members and
      // (phones) Catalog are in the account menu. Desktop: Catalog in the sidebar, Tools last.
      const bar = manager.getByRole('navigation', { name: 'Company' });
      const account = manager.getByRole('banner').getByRole('button', { name: /^Account: / });
      await manager.goto(dashboard);
      expect(await bar.getByRole('link', { name: 'Home' }).getAttribute('aria-current')).toBe(
        'page',
      );
      if (name === 'phone') {
        expect(await bar.getByRole('link').allInnerTexts()).toEqual([
          'Home',
          'Items',
          'Scan',
          'Activity',
        ]);
        expect(await bar.getByRole('button', { name: /^More/ }).count()).toBe(0);
        const tools = bar.getByRole('button', { name: 'Tools', exact: true });
        expect(await height(tools)).toBeGreaterThanOrEqual(44);
        await checkAndShoot(manager, 'bar-closed');
        await tap(tools);
        const menu = manager.getByRole('menu', { name: 'Tools' });
        expect(await menu.getByRole('menuitem').allInnerTexts()).toEqual([
          'Restock',
          'Import',
          'Export',
          'Print labels',
        ]);
        for (const item of await menu.getByRole('menuitem').all()) {
          expect(await height(item)).toBeGreaterThanOrEqual(44);
        }
        await checkAndShoot(manager, 'bar-tools-open');
        await manager.keyboard.press('Escape');
        await tap(account);
        const accountMenu = manager.getByRole('menu', { name: /^Account: / });
        expect(await accountMenu.getByRole('menuitem').allInnerTexts()).toEqual([
          'Settings',
          'Members',
          'Catalog',
          'Sign out',
        ]);
        for (const item of await accountMenu.getByRole('menuitem').all()) {
          expect(await height(item)).toBeGreaterThanOrEqual(44);
        }
        await checkAndShoot(manager, 'account-open');
        await tap(accountMenu.getByRole('menuitem', { name: 'Settings' }));
        await manager.getByRole('heading', { level: 1, name: 'Settings' }).waitFor();
        await tap(account);
        expect(
          await manager.getByRole('menuitem', { name: 'Settings' }).getAttribute('aria-current'),
        ).toBe('page');
        await checkAndShoot(manager, 'bar-settings');
        await manager.keyboard.press('Escape');
      } else {
        // Everything inline from 1024 px; Tools last, closed, opening to its four tools (D-191).
        expect(await bar.getByRole('link').allInnerTexts()).toEqual([
          'Home',
          'Items',
          'Scan',
          'Catalog',
          'Activity',
        ]);
        expect(await bar.getByRole('button', { name: /^More/ }).count()).toBe(0);
        const tools = bar.getByRole('button', { name: 'Tools', exact: true });
        expect(await tools.getAttribute('aria-expanded')).toBe('false');
        // By keyboard: a native button, so Enter opens it and Space closes it again.
        await tools.focus();
        await manager.keyboard.press('Enter');
        expect(await tools.getAttribute('aria-expanded')).toBe('true');
        expect(await bar.getByRole('link').allInnerTexts()).toEqual([
          'Home',
          'Items',
          'Scan',
          'Catalog',
          'Activity',
          'Restock',
          'Import',
          'Print labels',
        ]);
        expect(await bar.getByRole('button', { name: 'Export', exact: true }).isVisible()).toBe(
          true,
        );
        await checkAndShoot(manager, 'bar-tools-open');
        await tools.focus();
        await manager.keyboard.press('Space');
        expect(await tools.getAttribute('aria-expanded')).toBe('false');
        // The account menu opens when the mouse rests on it (D-204): Settings and Members.
        await account.hover();
        const accountMenu = manager.getByRole('menu', { name: /^Account: / });
        await accountMenu.waitFor();
        expect(await accountMenu.getByRole('menuitem').allInnerTexts()).toEqual([
          'Settings',
          'Members',
          'Sign out',
        ]);
        await checkAndShoot(manager, 'account-hover');
        await manager.mouse.move(10, 400);
        await accountMenu.waitFor({ state: 'detached' });
      }

      // A change, read again when the page comes back into view, is said politely.
      await asAdmin(env, async (db) => {
        await updateDoc(doc(db, `companies/${companyId}/items/${OK}`), {
          quantity: 0,
          lowStock: true,
        });
      });
      await employee.evaluate(() => {
        (
          globalThis as unknown as { document: { dispatchEvent: (e: unknown) => void } }
        ).document.dispatchEvent(new Event('visibilitychange'));
      });
      await card(employee, '3 Out-of-stock items').waitFor();
      await employee.getByRole('status').filter({ hasText: '3 Out-of-stock items' }).waitFor();

      for (const list of blocked) expect(list).toEqual([]);
    }, 300_000);
  },
);
