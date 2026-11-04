import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { categoryDocSchema, locationDocSchema, nameKey } from '@pilotbin/shared';
import { doc, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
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
 * E2E journey 12: "please confirm quantity", the manager's screens (D-093, D-109), at 390 px
 * (touch) and 1280 px, light and dark. On the Catalog, a category's row menu (by keyboard)
 * opens the sheet (the message with its counter, 7 days); Send asks about its 3 items; a
 * location with 201 is refused with its count and what to do; sending the category again has
 * nothing to send. Activity's Log words the send without the message; Requests lists it; an
 * Update on one item answers it; the request shows the answer and "Waiting"; Cancel asks first
 * and leaves the answer. Read-only: Stock count request is shown, off, with why. Who is asked
 * (D-111): the Items row menu for a manager, an employee, an archived item and a read-only
 * company; the sheet's Send to (arrow keys), Choose people (search, Space, the count, the
 * nobody-ticked refusal, 20 at most, the footer in view on a phone), the remembered people, the
 * result, Activity's wording and the Requests "To:" line. Real browser, real export, emulators.
 */
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false },
} as const;
const DAY = 86_400_000;
const INKS = 'catInksAAAAAAAAAAAA1';
const ROOM = 'locRoomAAAAAAAAAAAA1';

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
  'journey 12 (confirm requests, D-109) at %s',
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
        await reviewShot(page, `confirm-${label}-${width}-${colorScheme}`);
      }
      await page.emulateMedia({ colorScheme: 'light' });
    }

    /** A category with 3 items and a location with 201, seeded (the callables would be slow). */
    async function seedCatalog(companyId: string, manager: string) {
      const at = Timestamp.fromMillis(Date.UTC(2026, 9, 1));
      const audited = {
        status: 'active',
        createdAt: at,
        createdBy: manager,
        updatedAt: at,
        version: 1,
      };
      await asAdmin(env, async (db) => {
        await setDoc(
          doc(db, `companies/${companyId}/categories/${INKS}`),
          categoryDocSchema.parse({ name: 'Inks', nameLower: nameKey('Inks'), ...audited }),
        );
        await setDoc(
          doc(db, `companies/${companyId}/locations/${ROOM}`),
          locationDocSchema.parse({
            name: 'Back room',
            nameLower: nameKey('Back room'),
            ...audited,
          }),
        );
      });
      await seedItems(env, companyId, [
        ...['Black', 'Cyan', 'Magenta'].map((color, i) => ({
          id: `ink${String(i)}AAAAAAAAAAAAAAAA`.slice(0, 20),
          name: `${color} ink`,
          categoryId: INKS,
          quantity: 10,
        })),
        ...Array.from({ length: 201 }, (_, i) => ({
          id: `room${String(i).padStart(16, '0')}`,
          name: `Room item ${String(i)}`,
          locationId: ROOM,
          quantity: 1,
        })),
      ]);
    }

    const nav = (page: Page) => page.getByRole('navigation', { name: 'Company' });

    /** An open menu lies wholly on screen (an off-screen menu scrolls nothing, so check it). */
    async function menuOnScreen(page: Page) {
      const box = await page.getByRole('menu').boundingBox();
      const viewport = page.viewportSize();
      expect(box).not.toBeNull();
      expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport?.width ?? 0);
    }

    it('ask from the Catalog, the refusals, Requests, an answer, Cancel', async () => {
      const page = await newPage();
      const { uid, companyId } = await managerWithCompany(
        page,
        site.url,
        `confirm-${name}@example.com`,
        'Harbour Signs',
      );
      await seedCatalog(companyId, uid);
      await nav(page).getByRole('link', { name: 'Catalog' }).click();
      await page.getByRole('heading', { level: 1, name: 'Catalog' }).waitFor();

      // The row menu by keyboard: Enter opens it on Stock count request, Enter opens the sheet,
      // Escape closes it and focus returns to the menu button.
      const menu = page.getByRole('button', { name: 'More actions for Inks' });
      await menu.focus();
      await page.keyboard.press('Enter');
      expect(await page.getByRole('menuitem').allInnerTexts()).toEqual([
        'Stock count request',
        'Archive',
      ]);
      await menuOnScreen(page);
      await page.keyboard.press('Enter');
      const sheet = page.getByRole('dialog', { name: 'Stock count request for “Inks”' });
      await sheet.waitFor();
      expect(await sheet.getByLabel('Message').inputValue()).toBe(
        'Please confirm quantity. Thanks!',
      );
      await sheet.getByText('32/300').waitFor();
      expect(await sheet.getByLabel('Due in (days)').inputValue()).toBe('7');
      await checkAndShoot(page, 'sheet');
      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'hidden' });
      expect(
        await menu.evaluate(
          (el) =>
            el ===
            (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument
              .activeElement,
        ),
      ).toBe(true);

      // Send, by tap or click.
      const open = async () => {
        if (name === 'phone') await menu.tap();
        else await menu.click();
        await page.getByRole('menuitem', { name: 'Stock count request' }).click();
        await sheet.waitFor();
      };
      await open();
      await sheet.getByRole('button', { name: 'Send' }).click();
      await page
        .getByRole('status')
        .filter({ hasText: 'Stock count request sent to the team for 3 items.' })
        .waitFor();

      // Again: nothing to send, said as information.
      await open();
      await sheet.getByRole('button', { name: 'Send' }).click();
      await page
        .getByRole('status')
        .filter({
          hasText: 'Nothing to send: every item here is already in an open stock count request.',
        })
        .waitFor();

      // A location with 201 active items: refused, with its count and what to do.
      await page.getByRole('tab', { name: 'Locations' }).click();
      await page.getByRole('button', { name: 'More actions for Back room' }).click();
      await page.getByRole('menuitem', { name: 'Stock count request' }).click();
      const roomSheet = page.getByRole('dialog', { name: 'Stock count request for “Back room”' });
      await roomSheet.getByRole('button', { name: 'Send' }).click();
      await roomSheet
        .getByRole('alert')
        .filter({
          hasText: '“Back room” has 201 active items. A request can ask about at most 200',
        })
        .waitFor();
      await checkAndShoot(page, 'too-many');
      await roomSheet.getByRole('button', { name: 'Cancel' }).click();

      // Activity: the Log words it, never with the message.
      await nav(page).getByRole('link', { name: 'Activity' }).click();
      await page.getByText('asked the team to confirm 3 items in a category').waitFor();
      expect(await page.locator('main').innerText()).not.toContain('Please confirm quantity');

      // Requests: the list.
      await page
        .getByRole('navigation', { name: 'Activity views' })
        .getByRole('link', { name: 'Requests' })
        .click();
      const requests = page.getByRole('list', { name: 'Requests, newest first' });
      await requests.waitFor();
      const first = requests.getByRole('listitem').first();
      await first.getByText('Open', { exact: true }).waitFor();
      expect(await first.innerText()).toContain('0 answered · 3 remaining');
      expect(await first.innerText()).toContain('Sent by Morgan Manager');
      await checkAndShoot(page, 'requests');

      // An Update on one item answers it.
      await page.goto(`${site.url}/c/items/item/?item=ink0AAAAAAAAAAAAAAAA&company=${companyId}`);
      // The header's longer label (D-150): one line (an icon only on a phone), inside the page.
      const header = page.getByRole('button', { name: 'Stock count request' });
      const box = (await header.boundingBox()) ?? { x: 0, width: 0, height: 99 };
      expect(box.height).toBeLessThanOrEqual(48);
      expect(box.x + box.width).toBeLessThanOrEqual(Number(width));
      await checkAndShoot(page, 'item-header');
      await page.getByRole('button', { name: 'Update' }).click();
      const update = page.getByRole('dialog');
      await update.getByLabel('Quantity').fill('9');
      await update.getByRole('button', { name: 'Save' }).click();
      await update.waitFor({ state: 'hidden' });

      // The request: the answer (what it did, from its movement, D-121), and Waiting.
      await page.goto(`${site.url}/c/activity/?view=requests&company=${companyId}`);
      await page.getByRole('link', { name: /View 3 items/ }).click();
      const items = page.getByRole('list', { name: 'Items in this request' });
      await items.getByText(/^Updated \S+ → 9 each · Morgan Manager, /).waitFor();
      expect(await items.getByText('Waiting').count()).toBe(2);
      await page.getByText('1 answered · 2 remaining').waitFor();
      await checkAndShoot(page, 'request');

      // Cancel: asks first; answers stay.
      await page.getByRole('button', { name: 'Cancel request' }).click();
      const ask = page.getByRole('dialog', { name: 'Cancel this request?' });
      await ask
        .getByText('The 2 items not answered yet stop waiting. Answers already given stay.')
        .waitFor();
      await ask.getByRole('button', { name: 'Cancel request' }).click();
      await page
        .getByText('Request cancelled. Items not answered yet are no longer waiting.')
        .waitFor();
      await items.getByText('Not answered').first().waitFor();
      await items.getByText(/^Updated \S+ → 9 each · Morgan Manager, /).waitFor();
      expect(await page.getByRole('button', { name: 'Cancel request' }).count()).toBe(0);

      for (const list of blocked) expect(list).toEqual([]);
    }, 240_000);

    /** Members for the picker (D-111): seeded, as a manager reads them; Gina was removed. */
    async function seedPeople(companyId: string, manager: string) {
      const at = Timestamp.fromMillis(Date.UTC(2026, 9, 1));
      const person = (uid: string, displayName: string, status = 'active', role = 'employee') => ({
        uid,
        email: `${displayName.toLowerCase().replace(/\W+/g, '.')}@example.com`,
        displayName,
        role,
        status,
        joinedAt: at,
        invitedBy: manager,
        ...(status === 'removed' ? { removedAt: at, removedBy: manager } : {}),
      });
      await asAdmin(env, async (db) => {
        const people = [
          person('bobUidAAAAAAAAAAAAAAAAAAAAA', 'Bob Employee'),
          person('erinUidAAAAAAAAAAAAAAAAAAAA', 'Erin Lee'),
          person('moUidAAAAAAAAAAAAAAAAAAAAAA', 'Mo Manager', 'active', 'manager'),
          person('ginaUidAAAAAAAAAAAAAAAAAAAA', 'Gina Removed', 'removed'),
          ...Array.from({ length: 18 }, (_, i) =>
            person(
              `p${String(i).padStart(2, '0')}UidAAAAAAAAAAAAAAAAAAAA`.slice(0, 28),
              `Person ${String(i).padStart(2, '0')}`,
            ),
          ),
        ];
        for (const p of people) {
          await setDoc(doc(db, `companies/${companyId}/members/${p.uid}`), p);
        }
      });
      await seedItems(env, companyId, [
        { id: 'oldInkAAAAAAAAAAAAAA', name: 'Old ink', status: 'archived', quantity: 0 },
      ]);
    }

    it('who is asked (D-111): the Items row menu, Choose people, the remembered people, To:', async () => {
      const page = await newPage();
      const { uid, companyId } = await managerWithCompany(
        page,
        site.url,
        `audience-${name}@example.com`,
        'Harbour Signs',
      );
      await seedCatalog(companyId, uid);
      await seedPeople(companyId, uid);
      const tap = async (target: ReturnType<Page['getByRole']>) => {
        if (name === 'phone') await target.tap();
        else await target.click();
      };

      // The Items row menu: Stock count request, Report low stock (D-126), then Duplicate.
      await page.goto(`${site.url}/c/items/?company=${companyId}&q=black`);
      const more = page.getByRole('button', { name: 'More actions for Black ink' });
      await tap(more);
      expect(await page.getByRole('menuitem').allInnerTexts()).toEqual([
        'Stock count request',
        'Report low stock',
        'Duplicate',
        'Archive item',
      ]);
      // The longer label stays on one line, at 390 px too (D-150): one 44 px row.
      const ask = await page.getByRole('menuitem', { name: 'Stock count request' }).boundingBox();
      expect(ask?.height ?? 99).toBeLessThanOrEqual(44);
      await menuOnScreen(page);
      await checkAndShoot(page, 'items-menu-manager');
      await page.getByRole('menuitem', { name: 'Stock count request' }).click();
      const sheet = page.getByRole('dialog', { name: 'Stock count request for “Black ink”' });
      await sheet.waitFor();
      await sheet.getByText('This item.').waitFor();
      expect(await sheet.getByRole('radio', { name: 'Everyone' }).isChecked()).toBe(true);
      await checkAndShoot(page, 'sheet-everyone');

      // Send to by keyboard: the arrow moves to Choose people.
      await sheet.getByRole('radio', { name: 'Everyone' }).focus();
      await page.keyboard.press('ArrowDown');
      expect(await sheet.getByRole('radio', { name: 'Choose people' }).isChecked()).toBe(true);
      const people = sheet.getByRole('list', { name: 'People to ask' });
      await people.waitFor();
      const counter = sheet.getByRole('status');
      expect(await counter.innerText()).toBe('0 selected');
      // Active members of any role, the manager too; never a removed one.
      expect(await people.getByRole('checkbox').count()).toBe(22);
      expect(await people.getByText('Gina Removed').count()).toBe(0);
      await checkAndShoot(page, 'people-empty');

      // Nobody ticked: refused in the sheet, nothing sent.
      await sheet.getByRole('button', { name: 'Send' }).click();
      await sheet
        .getByRole('alert')
        .filter({ hasText: 'Choose at least one person, or send to everyone.' })
        .waitFor();
      await checkAndShoot(page, 'people-refused');

      // Search by name or email.
      const search = sheet.getByRole('searchbox', { name: 'Find people' });
      await search.fill('erin');
      expect(await people.getByRole('checkbox').count()).toBe(1);
      await checkAndShoot(page, 'people-search');
      await search.fill('');

      // Three ticked: Bob by Space from the keyboard, Erin and Mo by tap or click.
      await people.getByRole('checkbox', { name: /^Bob Employee/ }).focus();
      await page.keyboard.press('Space');
      await tap(people.getByRole('checkbox', { name: /^Erin Lee/ }));
      await tap(people.getByRole('checkbox', { name: /^Mo Manager/ }));
      expect(await counter.innerText()).toBe('3 selected');
      // 44 px rows; on a phone the counter and Send stay in view while the list scrolls.
      const row = await people.getByRole('listitem').first().locator('label').boundingBox();
      expect(row?.height ?? 0).toBeGreaterThanOrEqual(44);
      // From the top of the sheet: the footer must be in view however far the sheet is scrolled.
      await sheet.evaluate((dialog) => {
        (dialog as unknown as { scrollTop: number }).scrollTop = 0;
      });
      const viewport = page.viewportSize();
      for (const target of [counter, sheet.getByRole('button', { name: 'Send' })]) {
        const box = await target.boundingBox();
        expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(viewport?.height ?? 0);
      }
      await checkAndShoot(page, 'people-three');
      await sheet.getByRole('button', { name: 'Send' }).click();
      await sheet.waitFor({ state: 'hidden' });
      await page.getByText('Stock count request sent to 3 people for 1 item.').waitFor();

      // Another item: it opens on Choose people with nobody ticked; one tap brings the three back.
      await page.goto(`${site.url}/c/items/?company=${companyId}&q=cyan`);
      await tap(page.getByRole('button', { name: 'More actions for Cyan ink' }));
      await page.getByRole('menuitem', { name: 'Stock count request' }).click();
      const cyan = page.getByRole('dialog', { name: 'Stock count request for “Cyan ink”' });
      expect(await cyan.getByRole('radio', { name: 'Choose people' }).isChecked()).toBe(true);
      expect(await cyan.getByRole('status').innerText()).toBe('0 selected');
      await cyan.getByRole('button', { name: 'Same people as last time (3)' }).click();
      expect(await cyan.getByRole('status').innerText()).toBe('3 selected');
      // 20 at most: the rest turn off, and say why.
      const boxes = cyan.getByRole('list', { name: 'People to ask' }).getByRole('checkbox');
      for (let i = 0; (await cyan.getByRole('status').innerText()) !== '20 selected'; i += 1) {
        const box = boxes.nth(i);
        if (!(await box.isChecked())) await box.check();
      }
      await cyan.getByText('You can choose up to 20 people.').waitFor();
      expect(await boxes.and(page.locator(':disabled')).count()).toBe(2);
      await checkAndShoot(page, 'people-limit');
      await cyan.getByRole('button', { name: 'Cancel' }).click();

      // An archived item: Stock count request off, with why; no Duplicate.
      await page.goto(`${site.url}/c/items/?company=${companyId}&show=archived`);
      await tap(page.getByRole('button', { name: 'More actions for Old ink' }));
      const off = page.getByRole('menuitem', { name: /Stock count request/ });
      expect(await off.getAttribute('aria-disabled')).toBe('true');
      await off.getByText('This item is archived, so nobody can be asked about it.').waitFor();
      expect(await page.getByRole('menuitem').count()).toBe(1);
      await menuOnScreen(page);
      await checkAndShoot(page, 'items-menu-archived');
      await page.keyboard.press('Escape');

      // Activity says how many were asked; Requests says who, from the member list.
      await page.goto(`${site.url}/c/activity/?company=${companyId}`);
      await page.getByText('asked 3 people to confirm 1 item').waitFor();
      expect(await page.locator('main').innerText()).not.toContain('Please confirm quantity');
      await page.goto(`${site.url}/c/activity/?view=requests&company=${companyId}`);
      const requests = page.getByRole('list', { name: 'Requests, newest first' });
      await requests.getByText('To: Bob Employee, Erin Lee +1').waitFor();
      await checkAndShoot(page, 'requests-to');

      // An employee: Duplicate only.
      await page.goto(`${site.url}/c/members/?company=${companyId}`);
      const employee = await newPage();
      await inviteAndAccept(page, employee, `staff-${name}@example.com`, 'Sam Staff');
      await employee.getByRole('link', { name: 'Open Harbour Signs' }).click();
      await employee.waitForURL((url) => url.pathname.startsWith('/c/'));
      await employee.goto(`${site.url}/c/items/?company=${companyId}&q=black`);
      await tap(employee.getByRole('button', { name: 'More actions for Black ink' }));
      // No Stock count request for employees; Report low stock (D-126) and Duplicate.
      expect(await employee.getByRole('menuitem').allInnerTexts()).toEqual([
        'Report low stock',
        'Duplicate',
      ]);
      await menuOnScreen(employee);
      await checkAndShoot(employee, 'items-menu-employee');

      for (const list of blocked) expect(list).toEqual([]);
    }, 300_000);

    it('read-only: Stock count request is shown, off, with why', async () => {
      const page = await newPage();
      const { uid, companyId } = await managerWithCompany(
        page,
        site.url,
        `confirm-ro-${name}@example.com`,
        'Harbour Signs',
      );
      await seedCatalog(companyId, uid);
      await asAdmin(env, async (db) => {
        await updateDoc(doc(db, `companies/${companyId}/billing/subscription`), {
          status: 'trial_expired',
          trialEndsAt: Timestamp.fromMillis(Date.now() - DAY),
        });
      });
      // Until the access mode has loaded, writes stay on (D-068; the server would still refuse
      // them), so wait for the read-only state itself before looking at what it turns off.
      await page.goto(`${site.url}/c/catalog/?company=${companyId}`);
      await page.getByRole('heading', { level: 1, name: 'Catalog' }).waitFor();
      await page.getByText('Your trial has ended.').first().waitFor();
      await page.getByRole('button', { name: 'More actions for Inks' }).click();
      const ask = page.getByRole('menuitem', { name: /Stock count request/ });
      expect(await ask.getAttribute('aria-disabled')).toBe('true');
      await ask.getByText('Your trial has ended, so requests are turned off.').waitFor();
      expect(await page.getByRole('menuitem').count()).toBe(1);
      await menuOnScreen(page);
      await checkAndShoot(page, 'read-only-menu');

      // The Items row menu too (D-111): Stock count request off, with why; no Duplicate.
      await page.goto(`${site.url}/c/items/?company=${companyId}&q=black`);
      await page.getByText('Your trial has ended.').first().waitFor();
      await page.getByRole('button', { name: 'More actions for Black ink' }).click();
      const rowAsk = page.getByRole('menuitem', { name: /Stock count request/ });
      expect(await rowAsk.getAttribute('aria-disabled')).toBe('true');
      await rowAsk.getByText('Your trial has ended, so requests are turned off.').waitFor();
      // And Report low stock (D-126) and Archive item (D-119, D-154), off with why too.
      expect(await page.getByRole('menuitem').count()).toBe(3);
      expect(
        await page
          .getByRole('menuitem', { name: /^Report low stock/ })
          .getAttribute('aria-disabled'),
      ).toBe('true');
      expect(
        await page.getByRole('menuitem', { name: /^Archive item/ }).getAttribute('aria-disabled'),
      ).toBe('true');
      await menuOnScreen(page);
      await checkAndShoot(page, 'items-menu-read-only');

      await page.goto(`${site.url}/c/items/item/?item=ink0AAAAAAAAAAAAAAAA&company=${companyId}`);
      await page.getByText('Your trial has ended.').first().waitFor();
      const button = page.getByRole('button', { name: 'Stock count request' });
      await button.waitFor();
      expect(await button.isDisabled()).toBe(true);
      await page.getByText('Your trial has ended, so requests are turned off.').waitFor();
      for (const list of blocked) expect(list).toEqual([]);
    }, 180_000);
  },
);
