import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, Timestamp } from 'firebase/firestore';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asAdmin } from '../support/actors';
import { clearAuth, type TestUser } from '../support/auth-emulator';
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
  axeViolations,
  closeItemFilters,
  itemFilters,
  pageWidths,
  PASSWORD,
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 3, items part 6a (TEST_STRATEGY §9, D-079): the item list and an item's page.
 * Items are created through the callables (the form is 6b). A manager pages through 30 items
 * (count announced, focus on the first new one), searches (sort off, with the note), sorts
 * lowest first in one tap, opens an item, sees that no minimum is set, archives and restores it. An
 * employee sees no Archived filter, no "No minimum" marker and no archive. The phone add button
 * covers neither the last row nor the bottom bar. Real browser, real export, test emulators.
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
const list = (page: Page) => page.getByRole('list', { name: 'Items' });

async function login(page: Page, email: string) {
  await page.goto(`${site.url}/login/`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // A company opens on Home (D-117); Items is one tap from there.
  await page.waitForURL((url) => url.pathname === '/c/dashboard/');
  await page
    .getByRole('navigation', { name: 'Company' })
    .getByRole('link', { name: 'Items' })
    .click();
  await page.waitForURL((url) => url.pathname === '/c/items/');
}

async function setUp(name: string) {
  const email = `items-${name}@example.com`;
  const manager = await agreedUser(email, 'Morgan Manager');
  const created = await call(
    'createCompany',
    { name: 'Harbor Print Co.', timezone: 'America/Toronto', requestId: crypto.randomUUID() },
    manager.idToken,
  );
  const companyId = (created.body.result as { companyId: string }).companyId;
  const category = await call(
    'createReferenceEntry',
    { companyId, requestId: crypto.randomUUID(), entry: { kind: 'category', name: 'Ink' } },
    manager.idToken,
  );
  const categoryId = (category.body.result as { id: string }).id;
  const add = async (fields: Record<string, unknown>) => {
    const res = await call(
      'createItem',
      {
        companyId,
        requestId: crypto.randomUUID(),
        item: {
          categoryId: null,
          supplierId: null,
          locationId: null,
          unit: { label: 'each' },
          precision: 0,
          minQuantity: null,
          custom: {},
          ...fields,
        },
      },
      manager.idToken,
    );
    expect(res.status).toBe(200);
    return (res.body.result as { id: string }).id;
  };
  for (let n = 1; n <= 27; n += 1) {
    await add({
      name: `Stock item ${String(n).padStart(2, '0')}`,
      quantity: 10 + n,
      minQuantity: 2,
    });
  }
  const ink = await add({
    name: 'Black ink 700 ml',
    sku: 'INK-BK',
    categoryId,
    quantity: 3,
    minQuantity: 4,
  });
  await add({ name: 'Cyan ink 700 ml', sku: 'INK-CY', categoryId, quantity: 0, minQuantity: 2 });
  await add({ name: 'Laminate film', sku: 'LAM-15', quantity: 11 });
  return { email, manager, companyId, ink };
}

async function addEmployee(companyId: string, manager: TestUser, name: string) {
  const email = `items-staff-${name}@example.com`;
  const emp = await agreedUser(email, 'Bob Employee');
  const joined = Timestamp.now();
  await asAdmin(env, async (db) => {
    await setDoc(doc(db, `companies/${companyId}/members/${emp.uid}`), {
      uid: emp.uid,
      email,
      displayName: 'Bob Employee',
      role: 'employee',
      status: 'active',
      joinedAt: joined,
      invitedBy: manager.uid,
    });
    await setDoc(doc(db, `users/${emp.uid}/memberships/${companyId}`), {
      companyId,
      companyName: 'Harbor Print Co.',
      role: 'employee',
      status: 'active',
      joinedAt: joined,
    });
  });
  return email;
}

describe.each(Object.entries(VIEWPORTS))('journey 3 (items 6a) on %s', (name, viewport) => {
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

  it('a manager pages, searches, sorts, opens an item, archives and restores it', async () => {
    const { email, companyId } = await setUp(name);
    const page = await newPage();
    await login(page, email);
    await page.getByRole('heading', { level: 1, name: 'Items' }).waitFor();
    // Home first (D-117); Members and Settings are in the account menu (D-204).
    expect(await nav(page).getByRole('link').allInnerTexts()).toEqual(
      name === 'phone'
        ? ['Home', 'Items', 'Scan', 'Activity']
        : ['Home', 'Items', 'Scan', 'Catalog', 'Activity'],
    );
    await list(page).waitFor();
    expect(await list(page).getByRole('link').count()).toBe(25);
    expect(await page.getByRole('status').filter({ hasText: 'items shown' }).innerText()).toBe(
      '25 items shown',
    );
    expect(await axeViolations(page)).toEqual([]);
    const [scrollWidth, clientWidth] = await pageWidths(page);
    expect(scrollWidth).toBe(clientWidth);

    // Load more: the count is announced and focus moves to the first new item.
    await page.getByRole('button', { name: 'Load more' }).click();
    await page.getByRole('status').filter({ hasText: '30 items shown' }).waitFor();
    const focused = await page.locator(':focus').innerText();
    expect(focused).toContain('Stock item 23');
    expect(await page.getByRole('button', { name: 'Load more' }).count()).toBe(0);

    // Lowest stock first, one choice: the out-of-stock item leads.
    // On phones the sort is in the Filters sheet (D-184).
    await (await itemFilters(page)).getByLabel('Sort by').selectOption('quantity');
    await page.waitForURL((url) => url.searchParams.get('sort') === 'quantity');
    await closeItemFilters(page);
    await list(page).getByRole('link').first().filter({ hasText: 'Cyan ink 700 ml' }).waitFor();
    expect(await list(page).getByRole('link').first().innerText()).toContain('Out of stock');

    // A later word of a name is found too (D-214): "700" is in both inks' names, in no SKU.
    await page.getByRole('searchbox', { name: 'Search items by name or SKU' }).fill('700');
    await page.waitForURL((url) => url.searchParams.get('q') === '700');
    await list(page)
      .getByRole('link', { name: /Stock item/ })
      .first()
      .waitFor({ state: 'detached' });
    await list(page).getByRole('link').nth(1).waitFor();
    expect(await list(page).getByRole('link').allInnerTexts()).toEqual([
      expect.stringContaining('Black ink 700 ml'),
      expect.stringContaining('Cyan ink 700 ml'),
    ]);

    // Search: name or SKU, the sort is off and the page says why.
    await page.getByRole('searchbox', { name: 'Search items by name or SKU' }).fill('ink-');
    await page.waitForURL((url) => url.searchParams.get('q') === 'ink-');
    const filters = await itemFilters(page);
    await filters.getByText('Search results are in name order').waitFor();
    expect(await filters.getByLabel('Sort by').isDisabled()).toBe(true);
    await closeItemFilters(page);
    await list(page).getByRole('link').nth(1).waitFor();
    expect(await list(page).getByRole('link').allInnerTexts()).toHaveLength(2);

    // The item: manager hints and actions.
    await list(page)
      .getByRole('link', { name: /Black ink 700 ml/ })
      .click();
    await page.getByRole('heading', { level: 1, name: 'Black ink 700 ml' }).waitFor();
    await page.getByText('Low stock').first().waitFor();
    expect(await axeViolations(page)).toEqual([]);
    // Archive is in "⋯" (D-129).
    await page.getByRole('button', { name: 'More actions for Black ink 700 ml' }).click();
    await page.getByRole('menuitem', { name: 'Archive item' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Archive item' }).click();
    await page.getByText(/This item is archived/).waitFor();
    await page.getByRole('button', { name: 'Restore' }).click();
    await page.getByText('Restored “Black ink 700 ml”.').waitFor();

    // Back to the list as it was.
    await page.getByRole('link', { name: 'All items' }).click();
    await page.waitForURL((url) => url.searchParams.get('q') === 'ink-');
    await list(page).waitFor();

    // An item without a minimum: the hint on the row; the page leaves the unset row out (D-119).
    await page.goto(`${site.url}/c/items/?company=${companyId}&q=laminate`);
    await list(page).getByText('No minimum', { exact: true }).filter({ visible: true }).waitFor();
    await list(page)
      .getByRole('link', { name: /Laminate film/ })
      .click();
    const details = page.getByRole('region', { name: 'Details' });
    await details.getByText('Added', { exact: true }).waitFor();
    expect(await details.getByText('Minimum', { exact: true }).count()).toBe(0);
    for (const list of blocked) expect(list).toEqual([]);
  });

  it('an employee sees no Archived filter, no "No minimum" and no archive', async () => {
    const { manager, companyId } = await setUp(name);
    const email = await addEmployee(companyId, manager, name);
    const page = await newPage();
    await login(page, email);
    await list(page).waitFor();
    expect(await nav(page).getByRole('link').allInnerTexts()).toEqual(['Home', 'Items', 'Scan']);
    expect(await page.getByRole('button', { name: 'Archived' }).count()).toBe(0);
    expect(await page.getByText('No minimum', { exact: true }).count()).toBe(0);

    if (name === 'phone') {
      // The add button sits above the bottom bar and never covers the last row.
      const add = await page.getByRole('link', { name: 'Add item' }).boundingBox();
      const bar = await nav(page).boundingBox();
      if (add === null || bar === null) throw new Error('missing add button or bar');
      expect(add.y + add.height).toBeLessThanOrEqual(bar.y);
      await page.getByRole('button', { name: 'Load more' }).scrollIntoViewIfNeeded();
      await page.mouse.wheel(0, 20_000);
      // At the very bottom, neither the last row nor "Load more" is under the add button.
      const rows = list(page).getByRole('link');
      const last = await rows.nth((await rows.count()) - 1).boundingBox();
      const more = await page.getByRole('button', { name: 'Load more' }).boundingBox();
      const addAfter = await page.getByRole('link', { name: 'Add item' }).boundingBox();
      if (last === null || more === null || addAfter === null) throw new Error('missing row');
      expect(last.y + last.height).toBeLessThanOrEqual(addAfter.y);
      expect(more.y + more.height).toBeLessThanOrEqual(addAfter.y);
    }

    await list(page)
      .getByRole('link', { name: /Black ink 700 ml/ })
      .click();
    await page.getByRole('heading', { level: 1, name: 'Black ink 700 ml' }).waitFor();
    expect(await page.getByRole('button', { name: /Archive|Restore/ }).count()).toBe(0);
    expect(await axeViolations(page)).toEqual([]);
    for (const list of blocked) expect(list).toEqual([]);
  });
});
