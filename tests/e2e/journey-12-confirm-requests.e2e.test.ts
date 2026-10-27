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
import { axeViolations, managerWithCompany, pageWidths, reviewShot } from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 12: "please confirm quantity", the manager's screens (D-093, D-109), at 390 px
 * (touch) and 1280 px, light and dark. On the Catalog, a category's row menu (by keyboard)
 * opens the sheet (the message with its counter, 7 days); Send asks about its 3 items; a
 * location with 201 is refused with its count and what to do; sending the category again has
 * nothing to send. Activity's Log words the send without the message; Requests lists it; an
 * Update on one item answers it; the request shows the answer and "Waiting"; Cancel asks first
 * and leaves the answer. Read-only: Ask to confirm is shown, off, with why. Real browser, real
 * export, emulators.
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

      // The row menu by keyboard: Enter opens it on Ask to confirm, Enter opens the sheet,
      // Escape closes it and focus returns to the menu button.
      const menu = page.getByRole('button', { name: 'More actions for Inks' });
      await menu.focus();
      await page.keyboard.press('Enter');
      expect(await page.getByRole('menuitem').allInnerTexts()).toEqual([
        'Ask to confirm',
        'Archive',
      ]);
      await menuOnScreen(page);
      await page.keyboard.press('Enter');
      const sheet = page.getByRole('dialog', { name: 'Ask to confirm “Inks”' });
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
        await page.getByRole('menuitem', { name: 'Ask to confirm' }).click();
        await sheet.waitFor();
      };
      await open();
      await sheet.getByRole('button', { name: 'Send' }).click();
      await page
        .getByRole('status')
        .filter({ hasText: 'Asked the team to confirm 3 items.' })
        .waitFor();

      // Again: nothing to send, said as information.
      await open();
      await sheet.getByRole('button', { name: 'Send' }).click();
      await page
        .getByRole('status')
        .filter({
          hasText: 'Nothing to send: every item here is already waiting for a confirmation.',
        })
        .waitFor();

      // A location with 201 active items: refused, with its count and what to do.
      await page.getByRole('tab', { name: 'Locations' }).click();
      await page.getByRole('button', { name: 'More actions for Back room' }).click();
      await page.getByRole('menuitem', { name: 'Ask to confirm' }).click();
      const roomSheet = page.getByRole('dialog', { name: 'Ask to confirm “Back room”' });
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
      await page.getByRole('button', { name: 'Update' }).click();
      const update = page.getByRole('dialog');
      await update.getByLabel('Quantity').fill('9');
      await update.getByRole('button', { name: 'Save' }).click();
      await update.waitFor({ state: 'hidden' });

      // The request: the answer, and Waiting.
      await page.goto(`${site.url}/c/activity/?view=requests&company=${companyId}`);
      await page.getByRole('link', { name: /View 3 items/ }).click();
      const items = page.getByRole('list', { name: 'Items in this request' });
      await items.getByText(/^9 each · Morgan Manager, /).waitFor();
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
      await items.getByText(/^9 each · Morgan Manager, /).waitFor();
      expect(await page.getByRole('button', { name: 'Cancel request' }).count()).toBe(0);

      for (const list of blocked) expect(list).toEqual([]);
    }, 240_000);

    it('read-only: Ask to confirm is shown, off, with why', async () => {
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
      const ask = page.getByRole('menuitem', { name: /Ask to confirm/ });
      expect(await ask.getAttribute('aria-disabled')).toBe('true');
      await ask.getByText('Your trial has ended, so requests are turned off.').waitFor();
      expect(await page.getByRole('menuitem').count()).toBe(1);
      await menuOnScreen(page);
      await checkAndShoot(page, 'read-only-menu');

      await page.goto(`${site.url}/c/items/item/?item=ink0AAAAAAAAAAAAAAAA&company=${companyId}`);
      await page.getByText('Your trial has ended.').first().waitFor();
      const button = page.getByRole('button', { name: 'Ask to confirm' });
      await button.waitFor();
      expect(await button.isDisabled()).toBe(true);
      await page.getByText('Your trial has ended, so requests are turned off.').waitFor();
      for (const list of blocked) expect(list).toEqual([]);
    }, 180_000);
  },
);
