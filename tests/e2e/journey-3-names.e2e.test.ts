import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, Timestamp } from 'firebase/firestore';
import type { Browser, BrowserContext, Locator, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asAdmin } from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { call } from '../support/callables';
import { seedConfig } from '../support/config';
import {
  assertProjectIsDemo,
  emulators,
  PROJECT_ID,
  readRepoFile,
  REPO_ROOT,
} from '../support/emulators';
import { guardNetwork, launchChrome, VIEWPORTS } from './support/browser';
import {
  agreedUser,
  closeItemFilters,
  itemFilters,
  managerWithCompany,
  openFromNav,
  PASSWORD,
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 3, the names copy (D-082): the item screens read category, supplier and location
 * names once and keep them. Catalog changes made on this device reach the item form's pickers
 * and the list's Filter by at once; another member's change appears once the copy is two
 * minutes old (the page clock is moved forward, no sleeps).
 */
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

const nav = (page: Page) => page.getByRole('navigation', { name: 'Company' });
const dialog = (page: Page) => page.getByRole('dialog');

/** The visible text of a select's options, placeholder included. */
const options = async (select: Locator) =>
  (await select.locator('option').allTextContents()).map((text) => text.trim());

async function addEntry(page: Page, noun: string, entryName: string) {
  await page.getByRole('button', { name: `Add ${noun}` }).click();
  await dialog(page).getByLabel(/^Name/).fill(entryName);
  await dialog(page)
    .getByRole('button', { name: `Add ${noun}` })
    .click();
  await page
    .getByRole('status')
    .filter({ hasText: `Added “${entryName}”.` })
    .waitFor();
}

async function openItems(page: Page) {
  await nav(page).getByRole('link', { name: 'Items' }).click();
  await page.getByRole('heading', { level: 1, name: 'Items' }).waitFor();
}

async function openAddItem(page: Page) {
  await page.getByRole('link', { name: 'Add item' }).first().click();
  await page.getByRole('heading', { level: 1, name: 'Add item' }).waitFor();
  await page.getByLabel('Category', { exact: true }).waitFor();
}

describe.each(Object.entries(VIEWPORTS))('journey 3 (names copy) on %s', (name, viewport) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  let blocked: string[][] = [];

  async function newPage(): Promise<Page> {
    const context = await browser.newContext({ viewport });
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

  it('Catalog changes reach Add item and Filter by at once: new, renamed and archived entries', async () => {
    const page = await newPage();
    // Items reads the (empty) names: the copy the bug left stale. (A company opens on Home, D-117.)
    await managerWithCompany(page, site.url, `names-${name}@example.com`, 'Maple Hardware');
    await nav(page).getByRole('link', { name: 'Items' }).click();
    await page.getByRole('heading', { level: 1, name: 'Items' }).waitFor();

    await openFromNav(page, 'Catalog');
    await page.getByRole('heading', { level: 1, name: 'Catalog' }).waitFor();
    await addEntry(page, 'category', 'Paint');
    await addEntry(page, 'category', 'Brushes');
    // A category's Archive is in its row menu (D-109).
    await page.getByRole('button', { name: 'More actions for Brushes' }).click();
    await page.getByRole('menuitem', { name: 'Archive' }).click();
    await dialog(page).getByRole('button', { name: 'Archive' }).click();
    await page.getByRole('status').filter({ hasText: 'Archived “Brushes”.' }).waitFor();
    await page.getByRole('tab', { name: 'Suppliers' }).click();
    await addEntry(page, 'supplier', 'Acme Paints');
    await page.getByRole('tab', { name: 'Locations' }).click();
    await addEntry(page, 'location', 'Back room');
    await page.getByRole('button', { name: 'Edit Back room' }).click();
    await dialog(page).getByLabel(/^Name/).fill('Stock room');
    await dialog(page).getByRole('button', { name: 'Save' }).click();
    await page.getByRole('status').filter({ hasText: 'Saved “Stock room”.' }).waitFor();

    await openItems(page);
    await expect
      .poll(async () => options((await itemFilters(page)).getByLabel('Filter by')))
      .toEqual(['Any category, supplier or location', 'Paint', 'Acme Paints', 'Stock room']);
    await closeItemFilters(page);

    await openAddItem(page);
    await expect
      .poll(() => options(page.getByLabel('Category', { exact: true })))
      .toEqual(expect.arrayContaining(['Paint']));
    expect(await options(page.getByLabel('Category', { exact: true }))).not.toContain('Brushes');
    await expect
      .poll(() => options(page.getByLabel('Supplier', { exact: true })))
      .toContain('Acme Paints');
    await expect
      .poll(() => options(page.getByLabel('Location', { exact: true })))
      .toContain('Stock room');
    expect(await options(page.getByLabel('Location', { exact: true }))).not.toContain('Back room');
    for (const list of blocked) expect(list).toEqual([]);
  });

  it("another member's new category appears once the copy is two minutes old", async () => {
    const setup = await newPage();
    const { uid, companyId } = await managerWithCompany(
      setup,
      site.url,
      `names-clock-${name}@example.com`,
      'Maple Hardware',
    );
    // A second member, who adds a category through the callable (employees may, D-077).
    const email = `names-staff-${name}@example.com`;
    const staff = await agreedUser(email, 'Bob Employee');
    const joined = Timestamp.now();
    await asAdmin(env, async (db) => {
      await setDoc(doc(db, `companies/${companyId}/members/${staff.uid}`), {
        uid: staff.uid,
        email,
        displayName: 'Bob Employee',
        role: 'employee',
        status: 'active',
        joinedAt: joined,
        invitedBy: uid,
      });
      await setDoc(doc(db, `users/${staff.uid}/memberships/${companyId}`), {
        companyId,
        companyName: 'Maple Hardware',
        role: 'employee',
        status: 'active',
        joinedAt: joined,
      });
    });

    // The manager again, in a fresh session whose clock the test can move.
    const page = await newPage();
    await page.clock.install();
    await page.goto(`${site.url}/login/`);
    await page.getByLabel('Email').fill(`names-clock-${name}@example.com`);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    // A company opens on Home (D-117); Items is one tap from there.
    await page.waitForURL((url) => url.pathname === '/c/dashboard/');
    await page
      .getByRole('navigation', { name: 'Company' })
      .getByRole('link', { name: 'Items' })
      .click();
    await page.waitForURL((url) => url.pathname === '/c/items/');
    await page.getByRole('heading', { level: 1, name: 'Items' }).waitFor();

    const res = await call(
      'createReferenceEntry',
      { companyId, requestId: crypto.randomUUID(), entry: { kind: 'category', name: 'Varnish' } },
      staff.idToken,
    );
    expect(res.status).toBe(200);

    // Within the window the copy is used as it is: no read, so no Varnish yet.
    await openAddItem(page);
    await expect
      .poll(() => options(page.getByLabel('Category', { exact: true })))
      .not.toContain('Varnish');

    await page.clock.fastForward('02:01');
    await openItems(page);
    await openAddItem(page);
    await expect
      .poll(() => options(page.getByLabel('Category', { exact: true })))
      .toContain('Varnish');
    for (const list of blocked) expect(list).toEqual([]);
  });
});
