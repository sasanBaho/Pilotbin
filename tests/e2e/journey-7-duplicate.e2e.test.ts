import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  collection,
  doc,
  getDocs,
  setDoc,
  Timestamp,
  updateDoc,
  type DocumentData,
} from 'firebase/firestore';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asAdmin } from '../support/actors';
import { clearAuth, createUser, markEmailVerified, type TestUser } from '../support/auth-emulator';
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
import { axeViolations, pageWidths, PASSWORD, reviewShot } from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 7: Duplicate an item (D-098). A manager opens a row's "⋯" menu with the keyboard,
 * chooses Duplicate, and gets Add item pre-filled ("(copy)", no SKU, quantity 0, focus on the
 * name); nothing exists until Add item; a second copy is "(copy 2)". An employee's copy of an
 * item whose category was archived leaves the category and the stock levels out and says so.
 * Real browser, real export, test emulators.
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

const list = (page: Page) => page.getByRole('list', { name: 'Items' });

async function adminList(path: string): Promise<DocumentData[]> {
  let docs: DocumentData[] = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, path))).docs.map((d) => d.data());
  });
  return docs;
}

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
  const email = `dup-${name}@example.com`;
  const manager = await markEmailVerified(await createUser(email, 'Morgan Manager'));
  const created = await call(
    'createCompany',
    { name: 'Harbor Print Co.', timezone: 'America/Toronto', requestId: crypto.randomUUID() },
    manager.idToken,
  );
  const companyId = (created.body.result as { companyId: string }).companyId;
  const as = (callable: string, data: Record<string, unknown>) =>
    call(callable, { companyId, requestId: crypto.randomUUID(), ...data }, manager.idToken);
  const category = await as('createReferenceEntry', { entry: { kind: 'category', name: 'Ink' } });
  const categoryId = (category.body.result as { id: string }).id;
  const res = await as('createItem', {
    item: {
      name: 'Black ink 700 ml',
      sku: 'INK-BK',
      orderLink: 'https://www.amazon.ca/dp/B0123',
      categoryId,
      supplierId: null,
      locationId: null,
      unit: { label: 'each' },
      precision: 0,
      quantity: 7,
      minQuantity: 2,
      custom: {},
    },
  });
  expect(res.status).toBe(200);
  // A "Reorder up to" stored before D-136 (createItem no longer takes it), so Duplicate is seen
  // not to copy it.
  const itemId = (res.body.result as { id: string }).id;
  await asAdmin(env, async (db) => {
    await updateDoc(doc(db, `companies/${companyId}/items/${itemId}`), { reorderTarget: 10 });
  });
  return { email, manager, companyId, categoryId, as };
}

async function addEmployee(companyId: string, manager: TestUser, name: string) {
  const email = `dup-staff-${name}@example.com`;
  const emp = await markEmailVerified(await createUser(email, 'Bob Employee'));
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

describe.each(Object.entries(VIEWPORTS))('journey 7 (duplicate, D-098) on %s', (name, viewport) => {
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

  it('a manager duplicates by keyboard; nothing exists until Add item; then "(copy 2)"', async () => {
    const s = await setUp(name);
    const page = await newPage();
    await login(page, s.email);
    const more = list(page).getByRole('button', { name: 'More actions for Black ink 700 ml' });
    // Layout: the button sits inside its row, at the right end, 44 px; the open menu below it.
    const row = await list(page).getByRole('listitem').first().boundingBox();
    const box = await more.boundingBox();
    if (row === null || box === null) throw new Error('no row or button');
    expect([box.width, box.height]).toEqual([44, 44]);
    expect(row.x + row.width - (box.x + box.width)).toBeLessThanOrEqual(20);
    expect(box.y).toBeGreaterThanOrEqual(row.y);
    expect(box.y + box.height).toBeLessThanOrEqual(row.y + row.height);
    await more.focus();
    await page.keyboard.press('Enter');
    const duplicate = page.getByRole('menuitem', { name: 'Duplicate' });
    await duplicate.waitFor();
    // A manager's menu opens on Stock count request (D-111); the arrow moves past Report low stock
    // (D-126) to Duplicate.
    await page.locator('[role="menuitem"]:focus', { hasText: 'Stock count request' }).waitFor();
    await page.keyboard.press('ArrowDown');
    await page.locator('[role="menuitem"]:focus', { hasText: 'Report low stock' }).waitFor();
    await page.keyboard.press('ArrowDown');
    await page.locator('[role="menuitem"]:focus', { hasText: 'Duplicate' }).waitFor();
    expect(await more.getAttribute('aria-expanded')).toBe('true');
    const menu = await page.getByRole('menu').boundingBox();
    if (menu === null) throw new Error('no menu');
    expect(menu.y).toBeGreaterThanOrEqual(box.y + box.height);
    expect(Math.abs(menu.x + menu.width - (box.x + box.width))).toBeLessThanOrEqual(2);
    expect(await axeViolations(page)).toEqual([]);
    await reviewShot(page, `duplicate-${name}-menu`);
    await page.keyboard.press('Escape');
    expect(await page.getByRole('menu').count()).toBe(0);
    await page.locator('button:focus').and(more).waitFor();
    // Arrow Up opens the menu on its last item, Archive item (D-119, D-154); once more: Duplicate.
    await page.keyboard.press('ArrowUp');
    await page.locator('[role="menuitem"]:focus', { hasText: 'Archive item' }).waitFor();
    await page.keyboard.press('ArrowUp');
    await page.locator('[role="menuitem"]:focus', { hasText: 'Duplicate' }).waitFor();
    await page.keyboard.press('Enter');

    await page.getByRole('heading', { level: 1, name: 'Add item' }).waitFor();
    const nameField = page.getByLabel('Name', { exact: true });
    await page.locator('input:focus').and(nameField).waitFor();
    expect(await nameField.inputValue()).toBe('Black ink 700 ml (copy)');
    expect(await page.getByLabel('SKU', { exact: true }).inputValue()).toBe('');
    expect(await page.getByLabel('Starting quantity').inputValue()).toBe('0');
    expect(await page.getByLabel('Order link', { exact: true }).inputValue()).toBe(
      'https://www.amazon.ca/dp/B0123',
    );
    expect(await page.getByLabel(/^Minimum/).inputValue()).toBe('2');
    await page.getByText(/^A copy of “Black ink 700 ml”/).waitFor();
    const [scrollWidth, clientWidth] = await pageWidths(page);
    expect(scrollWidth).toBe(clientWidth);
    expect(await axeViolations(page)).toEqual([]);
    await reviewShot(page, `duplicate-${name}-form`);
    expect(await adminList(`companies/${s.companyId}/items`)).toHaveLength(1);

    await page.getByRole('button', { name: 'Add item' }).click();
    await page.getByRole('heading', { level: 1, name: 'Black ink 700 ml (copy)' }).waitFor();
    const items = await adminList(`companies/${s.companyId}/items`);
    const copy = items.find((i) => i['name'] === 'Black ink 700 ml (copy)');
    expect(copy).toMatchObject({
      quantity: 0,
      categoryId: s.categoryId,
      orderLink: 'https://www.amazon.ca/dp/B0123',
      minQuantity: 2,
    });
    // A stored "Reorder up to" isn't copied (D-137): the form no longer has it.
    expect(copy).not.toHaveProperty('reorderTarget');
    expect(copy).not.toHaveProperty('sku');
    expect(copy).not.toHaveProperty('photo');

    // From the list again: the next copy is "(copy 2)".
    await page.goto(`${site.url}/c/items/?company=${s.companyId}`);
    await list(page)
      .getByRole('button', { name: 'More actions for Black ink 700 ml', exact: true })
      .click();
    await page.getByRole('menuitem', { name: 'Duplicate' }).click();
    await page.getByLabel('Name', { exact: true }).waitFor();
    await page.waitForFunction(() => {
      const scope = globalThis as unknown as {
        document: { querySelector: (s: string) => { value: string } | null };
      };
      // The first input after the photo tile's file input (D-119): the name.
      return (
        scope.document
          .querySelector('main form input:not([type="file"])')
          ?.value.endsWith('(copy 2)') ?? false
      );
    });
    for (const list of blocked) expect(list).toEqual([]);
  }, 120_000);

  it("an employee's copy leaves out an archived category and the stock levels, and says so", async () => {
    const s = await setUp(name);
    const archived = await call(
      'archiveReferenceEntry',
      { companyId: s.companyId, kind: 'category', id: s.categoryId },
      s.manager.idToken,
    );
    expect(archived.status).toBe(200);
    const email = await addEmployee(s.companyId, s.manager, name);
    const page = await newPage();
    await login(page, email);
    await list(page).getByRole('button', { name: 'More actions for Black ink 700 ml' }).click();
    await page.getByRole('menuitem', { name: 'Duplicate' }).click();
    await page
      .getByText(
        // The stock levels are copied for an employee too since D-131.
        'Not copied: the category “Ink”, which is archived.',
        { exact: false },
      )
      .waitFor();
    expect(await page.getByLabel('Category', { exact: true }).inputValue()).toBe('');
    expect(await page.getByLabel(/^Minimum/).inputValue()).toBe('2');
    expect(await axeViolations(page)).toEqual([]);
    await reviewShot(page, `duplicate-${name}-employee-left-out`);
    await page.getByRole('button', { name: 'Add item' }).click();
    await page.getByRole('heading', { level: 1, name: 'Black ink 700 ml (copy)' }).waitFor();
    const copy = (await adminList(`companies/${s.companyId}/items`)).find(
      (i) => i['name'] === 'Black ink 700 ml (copy)',
    );
    expect(copy).toMatchObject({
      categoryId: null,
      minQuantity: 2,
      createdByName: 'Bob Employee',
    });
    expect(copy).not.toHaveProperty('reorderTarget');
    for (const list of blocked) expect(list).toEqual([]);
  }, 120_000);
});
