import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { confirmRequestDocSchema, confirmRequestItemDocSchema } from '@pilotbin/shared';
import { doc, getDoc, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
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
import { seedItems } from '../support/items';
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
 * E2E journey 13: "please confirm quantity", the members' screens (D-093, D-109, D-111), at 390 px
 * (touch) and 1280 px, light and dark. Requests are seeded as the server writes them (to one
 * employee only, one of them overdue); the answers go through the real adjustStock. The employee
 * sees "N items to confirm" on Items, the list (soonest due first, Overdue in words), a request's
 * items, an item's "Please confirm quantity" with Confirm (one tap: "Confirmed"), another's
 * Update with "Saving answers the request from …" (a different count: "Counted … (was …)"), and
 * History's labels. An item pointing at a request that no longer exists saves as an ordinary
 * change. A second employee, outside the audience, sees no banner, no request and no row.
 */
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false },
} as const;
const DAY = 86_400_000;
const BLACK = 'blackInkAAAAAAAAAAA1';
const CYAN = 'cyanInkAAAAAAAAAAAA1';
const YELLOW = 'yellowInkAAAAAAAAAA1';
const MAGENTA = 'magentaInkAAAAAAAAA1';
const SOON = 'reqSoonAAAAAAAAAAAA1';
const LATE = 'reqLateAAAAAAAAAAAA1';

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
  'journey 13 (members confirm, D-111) at %s',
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
        await reviewShot(page, `member-confirm-${label}-${width}-${colorScheme}`);
      }
      await page.emulateMedia({ colorScheme: 'light' });
    }

    /**
     * Two requests to the employee alone, as sendConfirmRequest writes them: one due in 3 days
     * about Black and Cyan, one overdue about Yellow; and Magenta pointing at a request that no
     * longer exists (a stale pointer the API can't make, D-109).
     */
    async function seedRequests(companyId: string, manager: string, employee: string) {
      const now = Date.now();
      const at = Timestamp.fromMillis(now - DAY);
      await seedItems(
        env,
        companyId,
        [
          { name: 'Black ink', quantity: 14 },
          { name: 'Cyan ink', quantity: 14 },
          { name: 'Yellow ink', quantity: 6 },
          { name: 'Magenta ink', quantity: 5 },
        ].map((item, i) => ({ ...item, id: [BLACK, CYAN, YELLOW, MAGENTA][i] ?? '' })),
      );
      await asAdmin(env, async (db) => {
        const send = async (
          id: string,
          items: string[],
          names: string[],
          dueMs: number,
          message: string,
        ) => {
          await setDoc(
            doc(db, `companies/${companyId}/confirmRequests/${id}`),
            confirmRequestDocSchema.parse({
              message,
              scope: { kind: 'items' },
              itemCount: items.length,
              remaining: items.length,
              status: 'open',
              dueAt: Timestamp.fromMillis(dueMs),
              createdBy: manager,
              createdByName: 'Morgan Manager',
              createdAt: at,
              updatedAt: at,
              audience: { kind: 'people', uids: [employee] },
              audienceKeys: [employee],
              confirmRequestId: id,
            }),
          );
          for (const [i, itemId] of items.entries()) {
            await setDoc(
              doc(db, `companies/${companyId}/confirmRequests/${id}/requestItems/${itemId}`),
              confirmRequestItemDocSchema.parse({
                itemName: names[i],
                unit: 'each',
                status: 'open',
              }),
            );
            await updateDoc(doc(db, `companies/${companyId}/items/${itemId}`), {
              pendingConfirm: true,
              confirmRequestId: id,
            });
          }
        };
        await send(
          SOON,
          [BLACK, CYAN],
          ['Black ink', 'Cyan ink'],
          now + 3 * DAY,
          'Shelf count before Friday, please.',
        );
        await send(LATE, [YELLOW], ['Yellow ink'], now - DAY, 'Please confirm quantity. Thanks!');
        await updateDoc(doc(db, `companies/${companyId}/items/${MAGENTA}`), {
          pendingConfirm: true,
          confirmRequestId: 'goneRequestAAAAAAAA1',
        });
      });
    }

    async function adminData(path: string) {
      let data: Record<string, unknown> | undefined;
      await asAdmin(env, async (db) => {
        data = (await getDoc(doc(db, path))).data();
      });
      return data;
    }

    it('an employee confirms one and counts another; outside the audience, nothing shows', async () => {
      const manager = await newPage();
      const { uid, companyId } = await managerWithCompany(
        manager,
        site.url,
        `boss13-${name}@example.com`,
        'Harbour Signs',
      );
      await manager.goto(`${site.url}/c/members/?company=${companyId}`);
      const staff = await newPage();
      const staffUid = await inviteAndAccept(
        manager,
        staff,
        `sam13-${name}@example.com`,
        'Sam Staff',
      );
      await manager.goto(`${site.url}/c/members/?company=${companyId}`);
      const other = await newPage();
      await inviteAndAccept(manager, other, `out13-${name}@example.com`, 'Out Sider');
      await seedRequests(companyId, uid, staffUid);
      const tap = async (target: ReturnType<Page['getByRole']>) => {
        if (name === 'phone') await target.tap();
        else await target.click();
      };

      // The banner: Black, Cyan and Yellow, from the two requests to Sam.
      await staff.goto(`${site.url}/c/items/?company=${companyId}`);
      const banner = staff.getByRole('link', { name: '3 items to confirm', exact: true });
      await banner.waitFor();
      expect((await banner.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      // Not announced on arrival: the live region stays empty.
      expect(await staff.locator('p[aria-live="polite"].sr-only').first().innerText()).toBe('');
      await checkAndShoot(staff, 'banner');

      // The list: soonest due first, Overdue in words, who asked, how many, the message.
      await tap(banner);
      const list = staff.getByRole('list', { name: 'Requests to confirm, soonest due first' });
      await list.waitFor();
      const rows = list.getByRole('listitem');
      expect(await rows.count()).toBe(2);
      expect(await rows.nth(0).innerText()).toMatch(/Overdue · was due/);
      expect(await rows.nth(0).innerText()).toContain('From Morgan Manager · 1 item to confirm');
      expect(await rows.nth(1).innerText()).toContain('Shelf count before Friday, please.');
      expect(await rows.nth(1).innerText()).toContain('2 items to confirm');
      await checkAndShoot(staff, 'list');

      // Its items, then Black ink: "Please confirm quantity" and one-tap Confirm.
      await tap(rows.nth(1).getByRole('link', { name: /See the 2 items/ }));
      await tap(
        staff
          .getByRole('list', { name: 'Items in this request' })
          .getByRole('link', { name: /Black ink/ }),
      );
      const row = staff.getByRole('group', { name: 'Please confirm quantity' });
      await row.waitFor();
      expect(await row.innerText()).toContain('From Morgan Manager');
      const confirm = row.getByRole('button', { name: /^Confirm 14 each/ });
      expect((await confirm.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      await checkAndShoot(staff, 'item-confirm');
      await tap(confirm);
      await staff.getByRole('status').filter({ hasText: 'Confirmed 14 each.' }).waitFor();
      await row.waitFor({ state: 'hidden' });
      await staff.getByText('confirmed 14 each').first().waitFor();
      await checkAndShoot(staff, 'history-confirmed');
      // A confirmation changes nothing: Usage has no counted line (D-109).
      const usage = staff.getByRole('region', { name: 'Usage' });
      await usage.getByRole('row', { name: /^Used/ }).waitFor();
      expect(await usage.getByRole('row', { name: /^of which counted/ }).count()).toBe(0);
      await checkAndShoot(staff, 'usage-plain');

      // Cyan ink: the Update dialog says saving answers it; a different count is "Counted".
      await staff.goto(`${site.url}/c/items/item/?item=${CYAN}&company=${companyId}`);
      await staff.getByRole('group', { name: 'Please confirm quantity' }).waitFor();
      await tap(staff.getByRole('button', { name: 'Update' }));
      const update = staff.getByRole('dialog', { name: 'Update stock' });
      await update.getByText('Saving answers the request from Morgan Manager').waitFor();
      await checkAndShoot(staff, 'dialog-line');
      await update.getByLabel('Quantity').fill('11');
      await update.getByRole('button', { name: 'Save' }).click();
      await update.waitFor({ state: 'hidden' });
      await staff.getByRole('status').filter({ hasText: 'Counted 11 each (was 14).' }).waitFor();
      await staff.getByText('counted 11 each (was 14)').first().waitFor();
      await checkAndShoot(staff, 'history-counted');
      // Usage: Used 3 this month, of which counted 3, under Used only; not added to it (D-109).
      const counted = staff.getByRole('region', { name: 'Usage' });
      const countedRow = counted.getByRole('row', { name: /^of which counted/ });
      await countedRow.waitFor();
      expect(await countedRow.count()).toBe(1);
      expect(
        await counted.getByRole('row', { name: /^Used/ }).getByRole('cell').first().innerText(),
      ).toBe('3 each');
      expect(await countedRow.getByRole('cell').first().innerText()).toBe('3 each');
      await checkAndShoot(staff, 'usage-counted');
      // The server agrees: that request is done.
      expect(await adminData(`companies/${companyId}/confirmRequests/${SOON}`)).toMatchObject({
        status: 'done',
        remaining: 0,
      });

      // A stale pointer: no row, and the save goes through as an ordinary change.
      await staff.goto(`${site.url}/c/items/item/?item=${MAGENTA}&company=${companyId}`);
      await staff.getByRole('button', { name: 'Update' }).waitFor();
      expect(await staff.getByRole('group', { name: 'Please confirm quantity' }).count()).toBe(0);
      await tap(staff.getByRole('button', { name: 'Update' }));
      await update.getByLabel('Quantity').fill('4');
      await update.getByRole('button', { name: 'Save' }).click();
      await staff.getByRole('status').filter({ hasText: 'Used 1 each. Now 4 each.' }).waitFor();
      const magenta = await adminData(`companies/${companyId}/items/${MAGENTA}`);
      expect(magenta?.['quantity']).toBe(4);
      expect(magenta !== undefined && 'pendingConfirm' in magenta).toBe(false);

      // One left (Yellow): the banner says so.
      await staff.goto(`${site.url}/c/items/?company=${companyId}`);
      await staff.getByRole('link', { name: '1 item to confirm', exact: true }).waitFor();

      // Outside the audience: no banner, no request, no row on an item that waits for Sam.
      await other.goto(`${site.url}/c/items/?company=${companyId}`);
      await other.getByRole('list', { name: 'Items' }).waitFor();
      await other.getByText('4 items shown').waitFor();
      expect(await other.getByRole('link', { name: /to confirm$/ }).count()).toBe(0);
      await other.goto(`${site.url}/c/items/item/?item=${YELLOW}&company=${companyId}`);
      await other.getByRole('button', { name: 'Update' }).waitFor();
      expect(await other.getByRole('group', { name: 'Please confirm quantity' }).count()).toBe(0);
      await other.goto(`${site.url}/c/items/confirm/?company=${companyId}`);
      await other.getByText('Nothing to confirm right now.').waitFor();
      await checkAndShoot(other, 'empty');
      // Even by the request's own address, nothing of it shows.
      await other.goto(`${site.url}/c/items/confirm/?company=${companyId}&request=${LATE}`);
      await other.getByText('This request is closed, or no longer exists.').waitFor();
      expect(await other.locator('main').innerText()).not.toContain('Please confirm quantity');

      for (const list of blocked) expect(list).toEqual([]);
    }, 360_000);
  },
);
