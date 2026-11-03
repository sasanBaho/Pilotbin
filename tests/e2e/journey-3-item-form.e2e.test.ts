import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDocs, setDoc, Timestamp, type DocumentData } from 'firebase/firestore';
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
 * E2E journey 3, items part 6b (TEST_STRATEGY §9, D-080): the item form. An employee adds an
 * item with no stock levels and sees no Edit. A manager adds an item and a category through
 * "New category", a supplier and a location through "New supplier…" and "New location…"
 * (D-152), edits it, and changes its unit with the confirmation. A double tap on Save
 * makes one item; a SKU used by an archived item is refused with its own message.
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

async function adminList(path: string): Promise<DocumentData[]> {
  let docs: DocumentData[] = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, path))).docs.map((d) => d.data());
  });
  return docs;
}

/** The document IDs at `path`. */
async function adminIds(path: string): Promise<string[]> {
  let ids: string[] = [];
  await asAdmin(env, async (db) => {
    ids = (await getDocs(collection(db, path))).docs.map((d) => d.id);
  });
  return ids;
}

const dialog = (page: Page) => page.getByRole('dialog');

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

async function company(name: string) {
  const email = `form-${name}@example.com`;
  const manager = await markEmailVerified(await createUser(email, 'Morgan Manager'));
  const res = await call(
    'createCompany',
    { name: 'Harbor Print Co.', timezone: 'America/Toronto', requestId: crypto.randomUUID() },
    manager.idToken,
  );
  return { email, manager, companyId: (res.body.result as { companyId: string }).companyId };
}

async function addEmployee(companyId: string, manager: TestUser, name: string) {
  const email = `form-staff-${name}@example.com`;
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

async function openForm(page: Page) {
  await page.getByRole('link', { name: 'Add item' }).first().click();
  await page.getByRole('heading', { level: 1, name: 'Add item' }).waitFor();
  await page.getByLabel('Name', { exact: true }).waitFor();
}

describe.each(Object.entries(VIEWPORTS))('journey 3 (item form, 6b) on %s', (name, viewport) => {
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

  it('an employee adds an item with stock levels (D-131) and sees no Edit', async () => {
    const { companyId, manager } = await company(name);
    const email = await addEmployee(companyId, manager, name);
    const page = await newPage();
    await login(page, email);
    await openForm(page);
    expect(await axeViolations(page)).toEqual([]);
    // No "New supplier…" or "New location…" for an employee (D-152); "New category…" stays.
    for (const label of ['Supplier', 'Location']) {
      expect(
        await page.getByLabel(label, { exact: true }).locator('option').allInnerTexts(),
      ).toEqual([`No ${label.toLowerCase()}`]);
    }
    await page.getByLabel('Name', { exact: true }).fill('Cleaning swabs');
    await page.getByLabel('Starting quantity').fill('5');
    await page.getByLabel(/^Minimum/).fill('2');
    // "Reorder up to" left every screen (D-136, D-137).
    expect(await page.getByLabel(/^Reorder up to/).count()).toBe(0);
    await page.getByRole('button', { name: 'Add item' }).click();
    await page.getByRole('heading', { level: 1, name: 'Cleaning swabs' }).waitFor();
    expect(await page.getByRole('link', { name: 'Edit', exact: true }).count()).toBe(0);
    const [item] = await adminList(`companies/${companyId}/items`);
    expect(item).toMatchObject({
      name: 'Cleaning swabs',
      quantity: 5,
      minQuantity: 2,
    });
    expect(item).not.toHaveProperty('reorderTarget');
    for (const list of blocked) expect(list).toEqual([]);
  });

  it('a manager adds an item and a category, edits it, and changes the unit with confirmation', async () => {
    const { email, companyId } = await company(name);
    const page = await newPage();
    await login(page, email);
    await openForm(page);

    // Field errors first.
    await page.getByLabel('Starting quantity').fill('2.5');
    await page.getByRole('button', { name: 'Add item' }).click();
    await page.getByText('Give the item a name.').waitFor();
    await page.getByText('Use a whole number (this item has no decimals).').waitFor();
    expect(await axeViolations(page)).toEqual([]);

    await page.getByLabel('Name', { exact: true }).fill('Matte vinyl 54 in');
    await page.getByLabel('SKU', { exact: true }).fill('VIN-MT-54');
    await page.getByLabel('Category', { exact: true }).selectOption('__new__');
    await dialog(page).getByLabel('Category name').fill('Vinyl');
    await dialog(page).getByRole('button', { name: 'Add category' }).click();
    await page
      .getByRole('dialog')
      .waitFor({ state: 'detached' })
      .catch(() => undefined);
    expect(
      await page.getByLabel('Category', { exact: true }).locator('option:checked').innerText(),
    ).toBe('Vinyl');

    // "New supplier…" (D-152): Cancel leaves the dropdown as it was, focus back on it.
    const supplier = page.getByLabel('Supplier', { exact: true });
    // As a tap or Tab would: selectOption alone changes the value without focusing it.
    await supplier.focus();
    await supplier.selectOption('__new__');
    await dialog(page).getByRole('heading', { name: 'Add a supplier' }).waitFor();
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      expect(await axeViolations(page)).toEqual([]);
      await reviewShot(page, `new-supplier-${name}-${colorScheme}`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await dialog(page)
      .waitFor({ state: 'detached' })
      .catch(() => undefined);
    expect(await supplier.inputValue()).toBe('');
    expect(await page.locator('select:focus').getAttribute('id')).toBe(
      await supplier.getAttribute('id'),
    );
    // Saved: selected, and the name typed above kept.
    await supplier.selectOption('__new__');
    await dialog(page).getByLabel(/^Name/).fill('Bolt Supply');
    await dialog(page)
      .getByLabel(/^Email/)
      .fill('orders@bolt.example');
    await dialog(page).getByRole('button', { name: 'Add supplier' }).click();
    await dialog(page)
      .waitFor({ state: 'detached' })
      .catch(() => undefined);
    expect(await supplier.locator('option:checked').innerText()).toBe('Bolt Supply');
    expect(await page.getByLabel('Name', { exact: true }).inputValue()).toBe('Matte vinyl 54 in');
    // The same name again, in other letters: the server's message; the dialog stays open.
    await supplier.selectOption('__new__');
    await dialog(page).getByLabel(/^Name/).fill('bolt supply');
    await dialog(page).getByRole('button', { name: 'Add supplier' }).click();
    await dialog(page)
      .getByText("There's already a supplier called “bolt supply”. Choose another name.")
      .waitFor();
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    expect(await supplier.locator('option:checked').innerText()).toBe('Bolt Supply');
    // "New location…", then the dialog by keyboard alone: Escape cancels (focus back on the
    // dropdown), typing and Enter saves. (Choosing a native option is the browser's own.)
    const location = page.getByLabel('Location', { exact: true });
    await location.focus();
    await location.selectOption('__new__');
    await dialog(page).getByRole('heading', { name: 'Add a location' }).waitFor();
    await page.keyboard.press('Escape');
    await dialog(page)
      .waitFor({ state: 'detached' })
      .catch(() => undefined);
    expect(await location.inputValue()).toBe('');
    expect(await page.locator('select:focus').getAttribute('id')).toBe(
      await location.getAttribute('id'),
    );
    await location.selectOption('__new__');
    await dialog(page).getByRole('heading', { name: 'Add a location' }).waitFor();
    await page.keyboard.type('Back room');
    await page.keyboard.press('Enter');
    await dialog(page)
      .waitFor({ state: 'detached' })
      .catch(() => undefined);
    expect(await location.locator('option:checked').innerText()).toBe('Back room');
    await reviewShot(page, `new-location-${name}-picked`);

    await page.getByLabel('Starting quantity').fill('3');
    await page.getByLabel(/^Minimum/).fill('1');
    const [scrollWidth, clientWidth] = await pageWidths(page);
    expect(scrollWidth).toBe(clientWidth);
    await page.getByRole('button', { name: 'Add item' }).click();
    await page.getByRole('heading', { level: 1, name: 'Matte vinyl 54 in' }).waitFor();
    const categories = await adminList(`companies/${companyId}/categories`);
    expect(categories.map((c) => c['name'] as string)).toEqual(['Vinyl']);
    const suppliers = await adminList(`companies/${companyId}/suppliers`);
    expect(suppliers.map((c) => c['name'] as string)).toEqual(['Bolt Supply']);
    const locations = await adminList(`companies/${companyId}/locations`);
    expect(locations.map((c) => c['name'] as string)).toEqual(['Back room']);
    const [made] = await adminList(`companies/${companyId}/items`);
    expect(made?.['supplierId']).toBe((await adminIds(`companies/${companyId}/suppliers`))[0]);
    expect(made?.['locationId']).toBe((await adminIds(`companies/${companyId}/locations`))[0]);

    // Edit: rename, then a unit change after stock was recorded asks first.
    await page.getByRole('link', { name: 'Edit', exact: true }).click();
    await page.getByRole('heading', { level: 1, name: 'Edit item' }).waitFor();
    expect(await page.getByLabel('Starting quantity').count()).toBe(0);
    await page.getByLabel('Name', { exact: true }).fill('Matte vinyl, 54 in');
    // Exact: a manager's form also has "Unit cost" (D-136).
    await page.getByLabel('Unit', { exact: true }).selectOption('__other__');
    await dialog(page).getByLabel('Unit name').fill('sheet');
    await dialog(page).getByRole('button', { name: 'Use this unit' }).click();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await dialog(page)
      .getByText(/Quantities won’t be converted: 3 each will read 3 sheet\./)
      .waitFor();
    expect(await axeViolations(page)).toEqual([]);
    await dialog(page).getByRole('button', { name: 'Change the unit' }).click();
    await page.getByRole('heading', { level: 1, name: 'Matte vinyl, 54 in' }).waitFor();
    await page.getByRole('region', { name: 'Stock', exact: true }).getByText('sheet').waitFor();
    const [item] = await adminList(`companies/${companyId}/items`);
    expect(item).toMatchObject({ name: 'Matte vinyl, 54 in', unit: 'sheet', quantity: 3 });
    const audit = await adminList(`companies/${companyId}/auditLog`);
    expect(audit.find((e) => e['action'] === 'item.updated')?.['metadata']).toMatchObject({
      unitFrom: 'each',
      unitTo: 'sheet',
      unitChangeConfirmed: true,
    });
    expect(audit.some((e) => e['action'] === 'unit.added')).toBe(true);
    for (const list of blocked) expect(list).toEqual([]);
  });

  it('the order link (D-097): an employee adds one; out of stock offers it; a manager clears it', async () => {
    const { email, companyId, manager } = await company(name);
    const staff = await addEmployee(companyId, manager, name);
    const page = await newPage();
    await login(page, staff);
    await openForm(page);
    const field = page.getByLabel('Order link', { exact: true });
    await page.getByLabel('Name', { exact: true }).fill('Black ink 700 ml');
    await field.fill('javascript:alert(1)');
    await page.getByLabel('Starting quantity').fill('0');
    await page.getByRole('button', { name: 'Add item' }).click();
    await page
      .getByText(
        'Use a web address, like shop.example.com/item. Other kinds of links can’t be used.',
      )
      .waitFor();
    // Focus moves to the field with the error (the only url field on the form).
    await page.locator('input[type="url"]:focus').waitFor();
    expect(await axeViolations(page)).toEqual([]);
    await reviewShot(page, `order-link-${name}-form-error`);
    // D-114: a bare address is fine; it goes out (and is stored) as https://.
    await field.fill('www.amazon.ca/dp/B0123');
    await field.blur();
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await reviewShot(page, `order-link-${name}-bare-domain-${colorScheme}`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
    await page.getByRole('button', { name: 'Add item' }).click();
    await page.getByRole('heading', { level: 1, name: 'Black ink 700 ml' }).waitFor();

    // Out of stock: the host in Details; no order button on the item card (D-129).
    const stock = page.getByRole('region', { name: 'Stock', exact: true });
    await stock.getByRole('button', { name: 'Update' }).waitFor();
    expect(await stock.getByRole('link').count()).toBe(0);
    for (const link of [page.getByRole('link', { name: /^amazon\.ca/ })]) {
      expect(await link.getAttribute('href')).toBe('https://www.amazon.ca/dp/B0123');
      expect(await link.getAttribute('target')).toBe('_blank');
      expect(await link.getAttribute('rel')).toBe('noopener noreferrer nofollow');
    }
    expect(await page.locator('main').innerText()).not.toContain('/dp/B0123');
    const [scrollWidth, clientWidth] = await pageWidths(page);
    expect(scrollWidth).toBe(clientWidth);
    expect(await axeViolations(page)).toEqual([]);
    await reviewShot(page, `order-link-${name}-item-out`);
    const [item] = await adminList(`companies/${companyId}/items`);
    expect(item?.['orderLink']).toBe('https://www.amazon.ca/dp/B0123');

    // A manager clears it from Edit.
    const boss = await newPage();
    await login(boss, email);
    await boss.goto(page.url());
    await boss.getByRole('link', { name: 'Edit', exact: true }).click();
    await boss.getByRole('heading', { level: 1, name: 'Edit item' }).waitFor();
    await reviewShot(boss, `order-link-${name}-edit`);
    await boss.getByLabel('Order link', { exact: true }).fill('');
    await boss.getByRole('button', { name: 'Save changes' }).click();
    await boss.getByRole('heading', { level: 1, name: 'Black ink 700 ml' }).waitFor();
    expect(await boss.getByRole('link', { name: /Where to order|amazon/ }).count()).toBe(0);
    const [cleared] = await adminList(`companies/${companyId}/items`);
    expect(cleared).not.toHaveProperty('orderLink');
    const audit = await adminList(`companies/${companyId}/auditLog`);
    expect(audit.map((e) => (e['metadata'] as Record<string, unknown>)['orderLink'])).toEqual(
      expect.arrayContaining(['added', 'removed']),
    );
    expect(JSON.stringify(audit)).not.toContain('amazon');
    for (const list of blocked) expect(list).toEqual([]);
  });

  it('a double tap on Save makes one item; an archived SKU is refused with its own message', async () => {
    const { email, manager, companyId } = await company(name);
    const old = await call(
      'createItem',
      {
        companyId,
        requestId: crypto.randomUUID(),
        item: {
          name: 'Old toner',
          sku: 'TON-1',
          categoryId: null,
          supplierId: null,
          locationId: null,
          unit: { label: 'each' },
          precision: 0,
          quantity: 0,
          minQuantity: null,
          custom: {},
        },
      },
      manager.idToken,
    );
    await call(
      'archiveItem',
      { companyId, id: (old.body.result as { id: string }).id },
      manager.idToken,
    );
    const page = await newPage();
    await login(page, email);
    await openForm(page);
    await page.getByLabel('Name', { exact: true }).fill('New toner');
    await page.getByLabel('SKU', { exact: true }).fill('ton-1');
    await page.getByRole('button', { name: 'Add item' }).click();
    await page
      .getByRole('alert')
      .filter({ hasText: 'An archived item already uses the SKU “ton-1”.' })
      .waitFor();
    expect(await axeViolations(page)).toEqual([]);

    await page.getByLabel('SKU', { exact: true }).fill('TON-2');
    await page.getByRole('button', { name: 'Add item' }).dblclick();
    await page.getByRole('heading', { level: 1, name: 'New toner' }).waitFor();
    const items = await adminList(`companies/${companyId}/items`);
    expect(items.filter((i) => i['name'] === 'New toner')).toHaveLength(1);
    const movements = await adminList(`companies/${companyId}/stockMovements`);
    expect(movements).toHaveLength(2);
    for (const list of blocked) expect(list).toEqual([]);
  });
});
