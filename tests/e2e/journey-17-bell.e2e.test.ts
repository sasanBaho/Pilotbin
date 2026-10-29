import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { confirmRequestDocSchema, stockMovementDocSchema } from '@pilotbin/shared';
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
 * E2E journey 17: the header's bell and the coloured navigation (D-118), at 390 px (touch) and
 * 1280 px, light and dark. Nobody has anything to do: no bell. A request for the employee alone:
 * the employee's bell goes straight to To confirm, the manager's straight to Activity → Requests.
 * A request for everyone too: the manager's bell has two kinds and opens a menu with both. A
 * change, read again when the page comes back into view, is said politely. The current page shows
 * without colour: bold, an edge bar, aria-current.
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

/** An open request for `uids` (or everyone) with `remaining` items left. */
async function request(
  companyId: string,
  id: string,
  managerUid: string,
  remaining: number,
  uids: string[] | 'everyone',
) {
  const at = Timestamp.fromMillis(Date.now() - DAY);
  const audience =
    uids === 'everyone' ? { kind: 'everyone' as const } : { kind: 'people' as const, uids };
  await asAdmin(env, async (db) => {
    await setDoc(
      doc(db, `companies/${companyId}/confirmRequests/${id}`),
      confirmRequestDocSchema.parse({
        message: 'Shelf count before Friday, please.',
        scope: { kind: 'items' },
        itemCount: remaining,
        remaining,
        status: 'open',
        dueAt: Timestamp.fromMillis(Date.now() + 3 * DAY),
        createdBy: managerUid,
        createdByName: 'Morgan Manager',
        createdAt: at,
        updatedAt: at,
        audience,
        audienceKeys: uids === 'everyone' ? ['everyone'] : uids,
        confirmRequestId: id,
      }),
    );
  });
}

describe.each(Object.entries(DEVICES))('journey 17 (the bell, D-118) at %s', (name, device) => {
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
      await reviewShot(page, `bell-${label}-${width}-${colorScheme}`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
  }

  const tap = async (target: Locator) => {
    if (name === 'phone') await target.tap();
    else await target.click();
  };
  const header = (page: Page) => page.getByRole('banner');
  const bellLink = (page: Page) => header(page).getByRole('link', { name: /^Notifications/ });
  const bellButton = (page: Page) => header(page).getByRole('button', { name: /^Notifications/ });
  const badge = (target: Locator) => target.locator('[aria-hidden="true"].rounded-full');
  const size = async (target: Locator): Promise<[number, number]> => {
    const box = await target.boundingBox();
    return [box?.width ?? 0, box?.height ?? 0];
  };
  const comeBack = (page: Page) =>
    page.evaluate(() => {
      (
        globalThis as unknown as { document: { dispatchEvent: (e: unknown) => void } }
      ).document.dispatchEvent(new Event('visibilitychange'));
    });

  it('nobody, one kind, two kinds; the menu; a change said; the coloured navigation', async () => {
    const manager = await newPage();
    const { uid: managerUid, companyId } = await managerWithCompany(
      manager,
      site.url,
      `bell-${name}@example.com`,
      'Harbour Lights',
    );
    const at = (page: string) => `${site.url}/c/${page}/?company=${companyId}`;
    await manager.goto(at('members'));
    const employee = await newPage();
    const employeeUid = await inviteAndAccept(
      manager,
      employee,
      `bell-staff-${name}@example.com`,
      'Sam Staff',
    );

    // Nobody has anything to do: no bell, for either.
    await manager.goto(at('dashboard'));
    await manager.getByRole('link', { name: '0 Items to confirm', exact: true }).waitFor();
    await employee.goto(at('dashboard'));
    await employee.getByRole('link', { name: '0 Items to confirm', exact: true }).waitFor();
    for (const page of [manager, employee]) {
      expect(await bellLink(page).count()).toBe(0);
      expect(await bellButton(page).count()).toBe(0);
    }
    await checkAndShoot(manager, 'none');

    // A request for the employee alone (3 items): one kind each.
    await request(companyId, 'bellStaffAAAAAAAAAA1', managerUid, 3, [employeeUid]);
    await employee.goto(at('items'));
    const staffBell = bellLink(employee);
    await staffBell.waitFor();
    expect(await staffBell.getAttribute('aria-label')).toBe('Notifications, 3 items to confirm');
    expect(await badge(staffBell).innerText()).toBe('3');
    const [w, h] = await size(staffBell);
    expect(Math.min(w, h)).toBeGreaterThanOrEqual(44);
    // The banner and the bell show the same number, read once for the page.
    await employee.getByRole('link', { name: '3 items to confirm', exact: true }).waitFor();
    await checkAndShoot(employee, 'one-employee');
    await tap(staffBell);
    await employee.waitForURL(/\/c\/items\/confirm\/\?company=/);

    await manager.goto(at('catalog'));
    const bossBell = bellLink(manager);
    await bossBell.waitFor();
    expect(await bossBell.getAttribute('aria-label')).toBe('Notifications, 1 open request');
    await checkAndShoot(manager, 'one-manager');
    await tap(bossBell);
    await manager.waitForURL(/\/c\/activity\/\?view=requests&company=/);

    // A request for everyone too (2 items): the manager has two kinds, and a menu.
    await request(companyId, 'bellAllAAAAAAAAAAAA1', managerUid, 2, 'everyone');
    await manager.goto(at('dashboard'));
    const menuBell = bellButton(manager);
    await menuBell.waitFor();
    expect(await menuBell.getAttribute('aria-label')).toBe(
      'Notifications, 2 items to confirm, 2 open requests',
    );
    expect(await badge(menuBell).innerText()).toBe('4');
    await checkAndShoot(manager, 'two');
    await tap(menuBell);
    const menu = manager.getByRole('menu', { name: /^Notifications/ });
    expect(await menu.getByRole('menuitem').allInnerTexts()).toEqual([
      '2 items to confirm',
      '2 open requests',
    ]);
    for (const item of await menu.getByRole('menuitem').all()) {
      expect((await size(item))[1]).toBeGreaterThanOrEqual(44);
    }
    await checkAndShoot(manager, 'menu-open');
    await tap(menu.getByRole('menuitem', { name: '2 open requests' }));
    await manager.waitForURL(/\/c\/activity\/\?view=requests&company=/);
    // By keyboard: the menu, then Escape back to the bell.
    await manager.goto(at('catalog'));
    await bellButton(manager).focus();
    await manager.keyboard.press('ArrowDown');
    await manager
      .getByRole('menuitem', { name: '2 items to confirm' })
      .and(manager.locator(':focus'))
      .waitFor();
    await manager.keyboard.press('Escape');
    await bellButton(manager).and(manager.locator(':focus')).waitFor();

    // A change, read again when the page comes back into view, is said politely; the first
    // load was not.
    await employee.goto(at('dashboard'));
    await bellLink(employee).waitFor();
    expect(await header(employee).getByRole('status').innerText()).toBe('');
    await asAdmin(env, async (db) => {
      await updateDoc(doc(db, `companies/${companyId}/confirmRequests/bellStaffAAAAAAAAAA1`), {
        remaining: 1,
      });
    });
    await comeBack(employee);
    await header(employee)
      .getByRole('status')
      .filter({ hasText: 'Notifications, 3 items to confirm.' })
      .waitFor();

    // An answer with a note (D-121). The manager has looked at Requests on this device, so new
    // answers count from then: the bell says so, the request shows what was done and the note,
    // and looking at Requests clears it.
    await manager.goto(`${site.url}/c/activity/?view=requests&company=${companyId}`);
    await manager.getByRole('list', { name: 'Requests, newest first' }).waitFor();
    const MOVE = 'mv_bellAnswerAAAAAAAAA1';
    const answeredAt = Timestamp.now();
    await asAdmin(env, async (db) => {
      await setDoc(
        doc(db, `companies/${companyId}/stockMovements/${MOVE}`),
        stockMovementDocSchema.parse({
          itemId: 'bellItemAAAAAAAAAAA1',
          itemName: 'Cyan ink',
          unit: 'each',
          previousQuantity: 3,
          newQuantity: 5,
          delta: 2,
          source: { type: 'manual' },
          mode: 'set',
          performedBy: employeeUid,
          performedByName: 'Sam Staff',
          requestId: crypto.randomUUID(),
          note: 'Two more behind the shelf',
          confirm: { requestId: 'bellStaffAAAAAAAAAA1' },
          createdAt: answeredAt,
        }),
      );
      await setDoc(
        doc(
          db,
          `companies/${companyId}/confirmRequests/bellStaffAAAAAAAAAA1/requestItems/bellItemAAAAAAAAAAA1`,
        ),
        {
          itemName: 'Cyan ink',
          unit: 'each',
          status: 'answered',
          movementId: MOVE,
          answeredBy: employeeUid,
          answeredByName: 'Sam Staff',
          answeredAt,
          answeredQuantity: 5,
        },
      );
      await updateDoc(doc(db, `companies/${companyId}/confirmRequests/bellStaffAAAAAAAAAA1`), {
        updatedAt: Timestamp.now(),
      });
    });
    await manager.goto(at('catalog'));
    const answersBell = bellButton(manager);
    await answersBell.waitFor();
    expect(await answersBell.getAttribute('aria-label')).toMatch(/1 request with new answers$/);
    await checkAndShoot(manager, 'answers');
    await tap(answersBell);
    await tap(manager.getByRole('menuitem', { name: '1 request with new answers' }));
    await manager.waitForURL(/\/c\/activity\/\?view=requests&company=/);
    await manager.getByRole('list', { name: 'Requests, newest first' }).waitFor();
    // The request the answer belongs to.
    await manager.goto(
      `${site.url}/c/activity/?view=requests&request=bellStaffAAAAAAAAAA1&company=${companyId}`,
    );
    const answered = manager.getByRole('list', { name: 'Items in this request' });
    await answered.getByText(/^Updated 3 → 5 each · Sam Staff, /).waitFor();
    await answered.getByText('Note: Two more behind the shelf').waitFor();
    await checkAndShoot(manager, 'answer-note');
    // Looked at: the bell no longer counts it.
    await manager.goto(at('catalog'));
    await bellButton(manager).waitFor();
    expect(await bellButton(manager).getAttribute('aria-label')).not.toMatch(/new answers/);

    // The navigation (D-118): each entry its hue; the current page bold, with an edge bar and
    // aria-current, not colour alone.
    await manager.goto(at('items'));
    const nav = manager.getByRole('navigation', { name: 'Company' });
    const items = nav.getByRole('link', { name: 'Items' });
    expect(await items.getAttribute('aria-current')).toBe('page');
    const weight = (target: Locator) =>
      target.evaluate((el) =>
        Number(
          (
            globalThis as unknown as { getComputedStyle: (e: unknown) => { fontWeight: string } }
          ).getComputedStyle(el).fontWeight,
        ),
      );
    expect(await weight(items)).toBeGreaterThanOrEqual(700);
    expect(await weight(nav.getByRole('link', { name: 'Home' }))).toBeLessThan(700);
    const bar = items.locator('[data-edge-bar]');
    const [barW, barH] = await size(bar);
    expect(barW * barH).toBeGreaterThan(0);
    expect(await nav.locator('[data-edge-bar]').count()).toBe(1);
    await checkAndShoot(manager, name === 'phone' ? 'nav-bar' : 'nav-sidebar');

    for (const list of blocked) expect(list).toEqual([]);
  }, 300_000);
});
