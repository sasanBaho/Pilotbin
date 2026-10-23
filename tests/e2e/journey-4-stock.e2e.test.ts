import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { stockMovementDocSchema, type StockMovementDoc } from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, setDoc, Timestamp } from 'firebase/firestore';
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
import { axeViolations, pageWidths, PASSWORD } from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 4, stock part (TEST_STRATEGY §9, D-084, D-085): on an item's page an employee
 * records stock used and a manager adds stock; a count that conflicts with someone else's change
 * offers "Count again" and "Save anyway"; a double tap on Save makes one movement; History shows
 * managers the audit entries and movements, employees the movements only. Real browser, real
 * static export, test emulators only.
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

const dialog = (page: Page) => page.getByRole('dialog');

async function login(page: Page, email: string) {
  await page.goto(`${site.url}/login/`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => url.pathname === '/c/items/');
}

interface Setup {
  companyId: string;
  itemId: string;
  manager: TestUser;
  managerEmail: string;
  employee: TestUser;
  employeeEmail: string;
}

async function setup(name: string): Promise<Setup> {
  const managerEmail = `stock-${name}@example.com`;
  const manager = await markEmailVerified(await createUser(managerEmail, 'Morgan Manager'));
  const created = await call(
    'createCompany',
    { name: 'Harbor Bakery', timezone: 'America/Toronto', requestId: crypto.randomUUID() },
    manager.idToken,
  );
  const companyId = (created.body.result as { companyId: string }).companyId;
  const employeeEmail = `stock-staff-${name}@example.com`;
  const employee = await markEmailVerified(await createUser(employeeEmail, 'Bob Employee'));
  const joined = Timestamp.now();
  await asAdmin(env, async (db) => {
    await setDoc(doc(db, `companies/${companyId}/members/${employee.uid}`), {
      uid: employee.uid,
      email: employeeEmail,
      displayName: 'Bob Employee',
      role: 'employee',
      status: 'active',
      joinedAt: joined,
      invitedBy: manager.uid,
    });
    await setDoc(doc(db, `users/${employee.uid}/memberships/${companyId}`), {
      companyId,
      companyName: 'Harbor Bakery',
      role: 'employee',
      status: 'active',
      joinedAt: joined,
    });
  });
  const item = await call(
    'createItem',
    {
      companyId,
      requestId: crypto.randomUUID(),
      item: {
        name: 'Tiramisu',
        categoryId: null,
        supplierId: null,
        locationId: null,
        unit: { label: 'box' },
        precision: 0,
        quantity: 12,
        minQuantity: 4,
        custom: {},
      },
    },
    manager.idToken,
  );
  expect(item.status).toBe(200);
  const itemId = (item.body.result as { id: string }).id;
  return { companyId, itemId, manager, managerEmail, employee, employeeEmail };
}

async function openItem(page: Page, s: Setup) {
  await page.goto(`${site.url}/c/items/item/?item=${s.itemId}&company=${s.companyId}`);
  await page.getByRole('heading', { level: 1, name: 'Tiramisu' }).waitFor();
  await page.getByRole('button', { name: 'Used' }).waitFor();
}

async function adminItem(s: Setup) {
  let data: Record<string, unknown> | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, `companies/${s.companyId}/items/${s.itemId}`))).data();
  });
  return data ?? {};
}
async function manualMovements(s: Setup): Promise<StockMovementDoc[]> {
  let docs: StockMovementDoc[] = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, `companies/${s.companyId}/stockMovements`))).docs
      .map((d) => stockMovementDocSchema.parse(d.data()))
      .filter((m) => m.source.type === 'manual');
  });
  return docs;
}
const stock = (page: Page) => page.getByRole('region', { name: 'Stock', exact: true });
const notice = (page: Page, text: string) =>
  page.getByRole('status').filter({ hasText: text }).waitFor();

describe.each(Object.entries(VIEWPORTS))('journey 4 (stock, 4b) on %s', (name, viewport) => {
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

  it('an employee records stock used; a manager adds stock', async () => {
    const s = await setup(name);
    const page = await newPage();
    await login(page, s.employeeEmail);
    await openItem(page, s);
    // One row of three, each at least 48 px tall.
    const boxes = await Promise.all(
      ['Used', 'Add stock', 'Set counted quantity'].map((label) =>
        page.getByRole('button', { name: label }).boundingBox(),
      ),
    );
    const tops = new Set(boxes.map((b) => Math.round(b?.y ?? -1)));
    expect(tops.size).toBe(1);
    for (const box of boxes) expect(box?.height ?? 0).toBeGreaterThanOrEqual(48);

    await page.getByRole('button', { name: 'Used' }).click();
    const field = dialog(page).getByLabel('How many box were used?');
    expect(await field.getAttribute('inputmode')).toBe('decimal');
    await dialog(page).getByRole('button', { name: 'One more' }).click();
    await dialog(page).getByText('12 box → 10 box').waitFor();
    expect(await axeViolations(page)).toEqual([]);
    const [scrollWidth, clientWidth] = await pageWidths(page);
    expect(scrollWidth).toBe(clientWidth);
    await dialog(page).getByRole('button', { name: 'Save' }).click();
    await notice(page, 'Used 2 box. Now 10 box.');
    await expect.poll(() => stock(page).innerText()).toMatch(/10\s*box/);
    expect(await adminItem(s)).toMatchObject({ quantity: 10, lowStock: false });
    const [used] = await manualMovements(s);
    expect(used).toMatchObject({ delta: -2, mode: 'delta', performedBy: s.employee.uid });

    const managerPage = await newPage();
    await login(managerPage, s.managerEmail);
    await openItem(managerPage, s);
    await managerPage.getByRole('button', { name: 'Add stock' }).click();
    await dialog(managerPage).getByLabel('How many box to add?').fill('5');
    await dialog(managerPage).getByText('10 box → 15 box').waitFor();
    await dialog(managerPage).getByRole('button', { name: 'Save' }).click();
    await notice(managerPage, 'Added 5 box. Now 15 box.');
    expect((await adminItem(s))['quantity']).toBe(15);
    expect(await manualMovements(s)).toHaveLength(2);
    for (const list of blocked) expect(list).toEqual([]);
  });

  it('a count that conflicts: "Count again" starts from the new quantity; "Save anyway" saves', async () => {
    const s = await setup(name);
    const page = await newPage();
    await login(page, s.managerEmail);
    await openItem(page, s);

    // Someone else uses 1 while the manager counts.
    await page.getByRole('button', { name: 'Set counted quantity' }).click();
    await call(
      'adjustStock',
      {
        companyId: s.companyId,
        itemId: s.itemId,
        requestId: crypto.randomUUID(),
        mode: 'delta',
        delta: -1,
      },
      s.employee.idToken,
    );
    await dialog(page).getByLabel('How many box did you count?').fill('14');
    await dialog(page).getByRole('button', { name: 'Save' }).click();
    await dialog(page)
      .getByText(
        'The stock of “Tiramisu” changed while you were counting. Count again from the new quantity, or save 14 box anyway.',
      )
      .waitFor();
    expect(await axeViolations(page)).toEqual([]);
    await dialog(page).getByRole('button', { name: 'Count again' }).click();
    await dialog(page).getByText('Tiramisu · 11 box in stock').waitFor();
    await dialog(page).getByLabel('How many box did you count?').fill('13');
    await dialog(page).getByRole('button', { name: 'Save' }).click();
    await notice(page, 'Counted 13 box (was 11 box). Now 13 box.');

    // Again, and this time "Save anyway".
    await page.getByRole('button', { name: 'Set counted quantity' }).click();
    await call(
      'adjustStock',
      {
        companyId: s.companyId,
        itemId: s.itemId,
        requestId: crypto.randomUUID(),
        mode: 'delta',
        delta: 2,
      },
      s.employee.idToken,
    );
    await dialog(page).getByLabel('How many box did you count?').fill('12');
    await dialog(page).getByRole('button', { name: 'Save' }).click();
    await dialog(page).getByRole('button', { name: 'Save anyway' }).click();
    await notice(page, 'Counted 12 box (was 15 box). Now 12 box.');
    expect((await adminItem(s))['quantity']).toBe(12);
    const counts = (await manualMovements(s)).filter((m) => m.mode === 'set');
    expect(counts.map((m) => m.newQuantity).sort()).toEqual([12, 13]);
    for (const list of blocked) expect(list).toEqual([]);
  });

  it('History: newest first; managers also see the audit entries, employees only movements', async () => {
    const s = await setup(name);
    await call(
      'updateItem',
      {
        companyId: s.companyId,
        id: s.itemId,
        expectedVersion: 1,
        changes: { description: 'Coffee-soaked layers' },
      },
      s.manager.idToken,
    );
    const page = await newPage();
    await login(page, s.employeeEmail);
    await openItem(page, s);
    const history = (p: Page) => p.getByRole('list', { name: 'History, newest first' });
    const lines = async (p: Page) =>
      (await history(p).getByRole('listitem').locator('p').allTextContents()).map((t) =>
        t.replace(/\s+/g, ' ').trim(),
      );
    await history(page).waitFor();
    expect(await lines(page)).toEqual(['Morgan Manager added the item “Tiramisu” (12 box)']);
    await page.getByRole('button', { name: 'Used' }).click();
    await dialog(page).getByRole('button', { name: 'Save' }).click();
    await notice(page, 'Used 1 box. Now 11 box.');
    // At the top at once, from the result (no read), and read back after a reload.
    expect((await lines(page))[0]).toBe('Bob Employee used 1 box of “Tiramisu” (12 → 11)');
    await page.reload();
    await history(page).waitFor();
    expect(await lines(page)).toEqual([
      'Bob Employee used 1 box of “Tiramisu” (12 → 11)',
      'Morgan Manager added the item “Tiramisu” (12 box)',
    ]);
    expect(await axeViolations(page)).toEqual([]);

    const managerPage = await newPage();
    await login(managerPage, s.managerEmail);
    await openItem(managerPage, s);
    await history(managerPage).waitFor();
    expect(await lines(managerPage)).toEqual([
      'Bob Employee used 1 box of “Tiramisu” (12 → 11)',
      'Morgan Manager updated the item “Tiramisu”: description',
      'Morgan Manager added the item “Tiramisu” (12 box)',
    ]);
    // Each entry carries its date and time.
    expect(await history(managerPage).locator('time').count()).toBe(3);
    for (const list of blocked) expect(list).toEqual([]);
  });

  it('a double tap on Save makes one movement', async () => {
    const s = await setup(name);
    const page = await newPage();
    await login(page, s.employeeEmail);
    await openItem(page, s);
    // Every adjustStock request the page sends, and whether each has finished.
    const sent: Array<Promise<unknown>> = [];
    page.on('request', (request) => {
      if (request.url().includes('/adjustStock')) {
        sent.push(request.response().catch(() => null));
      }
    });
    await page.getByRole('button', { name: 'Used' }).click();
    await dialog(page).getByRole('button', { name: 'Save' }).dblclick();
    await notice(page, 'Used 1 box. Now 11 box.');
    await Promise.all(sent);
    expect(sent).toHaveLength(1);
    expect(await manualMovements(s)).toHaveLength(1);
    expect((await adminItem(s))['quantity']).toBe(11);
    for (const list of blocked) expect(list).toEqual([]);
  });
});
