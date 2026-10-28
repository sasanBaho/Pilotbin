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
 * E2E journey 4, stock part (TEST_STRATEGY §9, D-085, D-086, D-087): on an item's page the one
 * Update dialog records stock used (with a note), added and confirmed; a save that meets someone
 * else's change offers "Apply my change to the new quantity" and "Keep my total"; a double tap on
 * Save makes one movement; History shows managers the audit entries and movements, employees the
 * movements only, each note under its entry. Real browser, real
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
  await page.getByRole('button', { name: 'Update' }).waitFor();
}

/** Opens Update, types the quantity (and a note), and saves with the button's own label. */
async function update(page: Page, quantity: string, note?: string) {
  await page.getByRole('button', { name: 'Update' }).click();
  await dialog(page).getByLabel('Quantity').fill(quantity);
  if (note !== undefined) await dialog(page).getByLabel('Note (optional)').fill(note);
  await dialog(page)
    .getByRole('button', { name: /^(Save|Confirm)$/ })
    .click();
}

const historyList = (p: Page) => p.getByRole('region', { name: 'History' });
/**
 * Each History entry's lines: the sentence, the stock line for a stock change (D-100), and the
 * note when there is one.
 */
async function historyLines(p: Page): Promise<string[][]> {
  await historyList(p).getByRole('listitem').first().waitFor();
  const items = historyList(p).getByRole('listitem');
  const out: string[][] = [];
  for (let i = 0; i < (await items.count()); i += 1) {
    out.push(
      (await items.nth(i).locator('p').allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim()),
    );
  }
  return out;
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

describe.each(Object.entries(VIEWPORTS))(
  'journey 4 (stock: Update, note, History) on %s',
  (name, viewport) => {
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

    it('an employee uses stock with a note, a manager adds stock without one, then confirms; all in History', async () => {
      const s = await setup(name);
      const page = await newPage();
      await login(page, s.employeeEmail);
      await openItem(page, s);
      const box = await page.getByRole('button', { name: 'Update' }).boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(48);

      await page.getByRole('button', { name: 'Update' }).click();
      const quantity = dialog(page).getByLabel('Quantity');
      expect(await quantity.inputValue()).toBe('12');
      expect(await quantity.getAttribute('inputmode')).toBe('decimal');
      await dialog(page).getByText('Confirm quantity 12 box').waitFor();
      await dialog(page).getByRole('button', { name: 'One less' }).click();
      await dialog(page).getByRole('button', { name: 'One less' }).click();
      await dialog(page).getByText('Used 2 box: 12 → 10 box').waitFor();
      await dialog(page).getByLabel('Note (optional)').fill('Spilled two');
      await dialog(page).getByText('11/200').waitFor();
      expect(await axeViolations(page)).toEqual([]);
      const [scrollWidth, clientWidth] = await pageWidths(page);
      expect(scrollWidth).toBe(clientWidth);
      await dialog(page).getByRole('button', { name: 'Save' }).click();
      await notice(page, 'Used 2 box. Now 10 box.');
      await expect.poll(() => stock(page).innerText()).toMatch(/10\s*box/);
      const [used] = await manualMovements(s);
      expect(used).toMatchObject({
        mode: 'set',
        delta: -2,
        note: 'Spilled two',
        performedBy: s.employee.uid,
      });

      const managerPage = await newPage();
      await login(managerPage, s.managerEmail);
      await openItem(managerPage, s);
      await update(managerPage, '13');
      await notice(managerPage, 'Added 3 box. Now 13 box.');
      await update(managerPage, '13');
      await notice(managerPage, 'Confirmed 13 box.');
      await managerPage.reload();
      expect((await historyLines(managerPage)).slice(0, 3)).toEqual([
        ['Morgan Manager confirmed “Tiramisu”: 13 box', 'No change, 13 box'],
        ['Morgan Manager added 3 box to “Tiramisu”', '+3 → 13 box'],
        ['Bob Employee used 2 box of “Tiramisu”', '−2 → 10 box', 'Note: Spilled two'],
      ]);
      const all = await manualMovements(s);
      expect(all.filter((m) => m.note !== undefined)).toHaveLength(1);
      expect(all.find((m) => m.delta === 0)).toMatchObject({ mode: 'set', newQuantity: 13 });
      for (const list of blocked) expect(list).toEqual([]);
    });

    it('someone changed it meanwhile: "Apply my change to the new quantity", then "Keep my total"', async () => {
      const s = await setup(name);
      const page = await newPage();
      await login(page, s.managerEmail);
      await openItem(page, s);
      const useOne = () =>
        call(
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

      // Opened at 12; the employee takes it to 11; the manager meant +2.
      await page.getByRole('button', { name: 'Update' }).click();
      await useOne();
      await dialog(page).getByLabel('Quantity').fill('14');
      await dialog(page).getByRole('button', { name: 'Save' }).click();
      await dialog(page)
        .getByText('The stock of “Tiramisu” changed to 11 box while you were updating it.')
        .waitFor();
      await dialog(page).getByText('Added 2 box: 11 → 13 box').waitFor();
      await dialog(page).getByText('Added 3 box: 11 → 14 box').waitFor();
      expect(await axeViolations(page)).toEqual([]);
      await dialog(page)
        .getByRole('button', { name: 'Apply my change to the new quantity' })
        .click();
      await notice(page, 'Added 2 box. Now 13 box.');

      // Opened at 13; taken to 12 meanwhile; the manager keeps the total 10.
      await page.getByRole('button', { name: 'Update' }).click();
      await useOne();
      await dialog(page).getByLabel('Quantity').fill('10');
      await dialog(page).getByRole('button', { name: 'Save' }).click();
      await dialog(page).getByRole('button', { name: 'Keep my total' }).click();
      await notice(page, 'Used 2 box. Now 10 box.');
      expect((await adminItem(s))['quantity']).toBe(10);
      const mine = (await manualMovements(s)).filter((m) => m.performedBy === s.manager.uid);
      expect(mine.map((m) => [m.mode, m.delta]).sort()).toEqual([
        ['delta', 2],
        ['set', -2],
      ]);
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
      expect(await historyLines(page)).toEqual([
        ['Morgan Manager added the item “Tiramisu”', 'Started at 12 box'],
      ]);
      await update(page, '11');
      await notice(page, 'Used 1 box. Now 11 box.');
      // At the top at once, from the result (no read), and read back after a reload.
      expect((await historyLines(page))[0]).toEqual([
        'Bob Employee used 1 box of “Tiramisu”',
        '−1 → 11 box',
      ]);
      await page.reload();
      expect(await historyLines(page)).toEqual([
        ['Bob Employee used 1 box of “Tiramisu”', '−1 → 11 box'],
        ['Morgan Manager added the item “Tiramisu”', 'Started at 12 box'],
      ]);
      expect(await axeViolations(page)).toEqual([]);

      const managerPage = await newPage();
      await login(managerPage, s.managerEmail);
      await openItem(managerPage, s);
      expect(await historyLines(managerPage)).toEqual([
        ['Bob Employee used 1 box of “Tiramisu”', '−1 → 11 box'],
        ['Morgan Manager updated the item “Tiramisu”: description'],
        ['Morgan Manager added the item “Tiramisu” (12 box)'],
      ]);
      expect(await historyList(managerPage).locator('time').count()).toBe(3);
      for (const list of blocked) expect(list).toEqual([]);
    });

    it("a manager corrects an employee's change: the correction, its note and the Corrected tag in History", async () => {
      const s = await setup(name);
      // Bob records "used 2" (12 → 10); it was 1.
      await call(
        'adjustStock',
        {
          companyId: s.companyId,
          itemId: s.itemId,
          requestId: crypto.randomUUID(),
          mode: 'delta',
          delta: -2,
        },
        s.employee.idToken,
      );
      const page = await newPage();
      await login(page, s.managerEmail);
      await openItem(page, s);
      await historyList(page).waitFor();
      await page
        .getByRole('button', { name: 'Correct: Bob Employee used 2 box of “Tiramisu”' })
        .click();
      await dialog(page).getByText('That’s what was recorded: nothing to correct.').waitFor();
      await dialog(page).getByLabel('Amount').fill('1');
      await dialog(page).getByText('Correction: +1 box, 10 → 11 box').waitFor();
      await dialog(page).getByRole('button', { name: 'Save correction' }).click();
      await dialog(page).getByText('Say why you’re correcting it.').waitFor();
      expect(await axeViolations(page)).toEqual([]);
      await dialog(page).getByLabel('Why (required)').fill('Bob used one, not two');
      await dialog(page).getByRole('button', { name: 'Save correction' }).click();
      await page.getByText('Correction saved. Now 11 box.').first().waitFor();
      await expect.poll(() => stock(page).innerText()).toMatch(/11\s*box/);
      // Read back from Firestore after a reload.
      await page.reload();
      const lines = await historyLines(page);
      expect(lines[0]?.[0]).toMatch(
        /^Morgan Manager corrected Bob Employee’s change from .+: used 2 box → used 1 box$/,
      );
      expect(lines[0]?.[1]).toBe('+1 → 11 box');
      expect(lines[0]?.[2]).toBe('Note: Bob used one, not two');
      expect(lines[1]?.[0]).toBe('Bob Employee used 2 box of “Tiramisu”');
      await historyList(page).getByRole('listitem').nth(1).getByText('Corrected').waitFor();
      expect(
        await page.getByRole('button', { name: /^Correct: Bob Employee used 2 box/ }).count(),
      ).toBe(0);

      // The employee sees the correction, and has no Correct action.
      const employeePage = await newPage();
      await login(employeePage, s.employeeEmail);
      await openItem(employeePage, s);
      expect((await historyLines(employeePage))[0]?.[2]).toBe('Note: Bob used one, not two');
      expect(await employeePage.getByRole('button', { name: /^Correct:/ }).count()).toBe(0);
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
      await page.getByRole('button', { name: 'Update' }).click();
      await dialog(page).getByLabel('Quantity').fill('11');
      await dialog(page).getByRole('button', { name: 'Save' }).dblclick();
      await notice(page, 'Used 1 box. Now 11 box.');
      await Promise.all(sent);
      expect(sent).toHaveLength(1);
      expect(await manualMovements(s)).toHaveLength(1);
      expect((await adminItem(s))['quantity']).toBe(11);
      for (const list of blocked) expect(list).toEqual([]);
    });
  },
);
