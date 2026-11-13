import { mkdirSync, readFileSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
import { guardNetwork, launchChrome } from './support/browser';
import { agreedUser, axeViolations, pageWidths, PASSWORD, reviewShot } from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 8: the item page's layout (D-099), at 390 px and 1280 px, light and dark. A photo
 * as a thumbnail beside the name and status (the SKU in Details since D-129), opening a viewer that keeps focus inside and
 * returns it; the Photo menu by keyboard; the stock card (quantity, status, Update, and "Where to
 * order" when Low or Out); Details as label/value rows of at least 44 px; no photo controls on an
 * archived item; long names wrapping; nothing hidden under the phone bar; no text darker than
 * #1E2530. Real browser, real export, test emulators (Storage included).
 */
const VIEWPORTS = {
  phone: { width: 390, height: 844 },
  desktop: { width: 1280, height: 800 },
} as const;
const LANDSCAPE = readFileSync(`${REPO_ROOT}tests/e2e/fixtures/landscape.jpg`);
const LONG_NAME =
  'Extra-wide heavy-duty pressure-sensitive matte laminating film for outdoor banners, 54 in × 150 ft';
const LONG_SUPPLIER =
  'Grand & Toy Office Products and Industrial Supplies, Eastern Canada Division';
const LONG_WORD = 'Supercalifragilisticexpialidociouslaminatingandmountingsupplies';

let env: RulesTestEnvironment;
let site: { url: string; close: () => Promise<void> };
let browser: Browser;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
    storage: { ...emulators.storage, rules: readRepoFile('firebase/storage.rules') },
  });
  site = await serveStaticSite();
  browser = await launchChrome();
});

afterAll(async () => {
  await browser.close();
  await site.close();
  await env.cleanup();
});

async function setUp(name: string) {
  const email = `page-${name}@example.com`;
  const manager = await agreedUser(email, 'Morgan Manager');
  const created = await call(
    'createCompany',
    { name: 'Harbor Print Co.', timezone: 'America/Toronto', requestId: crypto.randomUUID() },
    manager.idToken,
  );
  const companyId = (created.body.result as { companyId: string }).companyId;
  const as = async (callable: string, data: Record<string, unknown>) => {
    const res = await call(callable, { companyId, ...data }, manager.idToken);
    expect(res.status, callable).toBe(200);
    return res.body.result as { id: string };
  };
  const entry = (kind: string, entryName: string) =>
    as('createReferenceEntry', {
      requestId: crypto.randomUUID(),
      entry: { kind, name: entryName },
    });
  const category = (await entry('category', 'Ink')).id;
  const supplier = (await entry('supplier', LONG_SUPPLIER)).id;
  const item = async (fields: Record<string, unknown>) =>
    (
      await as('createItem', {
        requestId: crypto.randomUUID(),
        item: {
          categoryId: category,
          supplierId: supplier,
          locationId: null,
          unit: { label: 'each' },
          precision: 0,
          minQuantity: 4,
          custom: {},
          ...fields,
        },
      })
    ).id;
  const ids = {
    low: await item({
      name: 'Black ink 700 ml',
      sku: 'INK-BK',
      quantity: 3,
      orderLink: 'https://www.amazon.ca/dp/B0123',
    }),
    out: await item({
      name: 'Cyan ink 700 ml',
      sku: 'INK-CY',
      quantity: 0,
      orderLink: 'https://www.amazon.ca/dp/B0456',
    }),
    plain: await item({ name: 'Laminate film', quantity: 20, minQuantity: null }),
    long: await item({ name: LONG_NAME, sku: LONG_WORD.slice(0, 60), quantity: 9 }),
    archived: await item({ name: 'Old toner', quantity: 2 }),
  };
  await as('archiveItem', { id: ids.archived });
  return { email, companyId, ids };
}

describe.each(Object.entries(VIEWPORTS))('journey 8 (item page, D-099) at %s', (name, viewport) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  let blocked: string[][] = [];

  async function newPage(colorScheme: 'light' | 'dark' = 'light'): Promise<Page> {
    const context = await browser.newContext({ viewport, colorScheme });
    blocked.push(await guardNetwork(context));
    contexts.push(context);
    const page = await context.newPage();
    pages.push(page);
    return page;
  }

  beforeEach(async () => {
    await env.clearFirestore();
    await env.clearStorage();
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

  async function open(page: Page, companyId: string, id: string, title: string) {
    await page.goto(`${site.url}/c/items/item/?item=${id}&company=${companyId}`);
    await page.getByRole('heading', { level: 1, name: title }).waitFor();
    // The names (category, supplier) have arrived.
    await page.getByText('Ink', { exact: true }).first().waitFor();
  }

  /** Layout rules every state must keep. */
  async function checkLayout(page: Page) {
    const [scrollWidth, clientWidth] = await pageWidths(page);
    expect(scrollWidth).toBe(clientWidth);
    expect(await axeViolations(page)).toEqual([]);
    // Every Details row is at least 44 px, with its label and value on the same line.
    const rows = page.getByRole('region', { name: 'Details' }).locator('dl > div');
    for (let i = 0; i < (await rows.count()); i += 1) {
      const row = rows.nth(i);
      const box = await row.boundingBox();
      const label = await row.locator('dt').boundingBox();
      const value = await row.locator('dd').boundingBox();
      if (box === null || label === null || value === null) throw new Error('no row');
      expect(box.height).toBeGreaterThanOrEqual(44);
      // Same line: the label's middle falls within the value's first line or its tap target.
      const middle = label.y + label.height / 2;
      expect(middle).toBeGreaterThanOrEqual(value.y);
      expect(middle).toBeLessThanOrEqual(value.y + Math.max(value.height, 44));
      expect(value.x).toBeGreaterThan(label.x + label.width - 1);
    }
    // No pure black, and no text darker than #1E2530.
    const darkest = await page.evaluate(() => {
      const scope = globalThis as unknown as {
        document: { querySelectorAll: (s: string) => ArrayLike<{ textContent: string | null }> };
        getComputedStyle: (el: unknown) => { color: string };
      };
      let found = '';
      for (const el of Array.from(scope.document.querySelectorAll('main *'))) {
        if ((el.textContent ?? '').trim() === '') continue;
        const [r = 0, g = 0, b = 0] = (scope.getComputedStyle(el).color.match(/\d+/g) ?? []).map(
          Number,
        );
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if (lum < 0.2126 * 0x1e + 0.7152 * 0x25 + 0.0722 * 0x30 - 0.5)
          found = `${String(r)},${String(g)},${String(b)}`;
      }
      return found;
    });
    expect(darkest).toBe('');
    // Phones: the end of the page clears the fixed bar.
    if (name === 'phone') {
      await page.mouse.wheel(0, 50_000);
      await page.waitForFunction(() => {
        const scope = globalThis as unknown as {
          scrollY: number;
          innerHeight: number;
          document: { documentElement: { scrollHeight: number } };
        };
        return scope.scrollY + scope.innerHeight >= scope.document.documentElement.scrollHeight - 1;
      });
      const bar = await page.getByRole('navigation', { name: 'Company' }).boundingBox();
      const history = await page.getByRole('heading', { name: 'History' }).boundingBox();
      const last = await page.locator('main > *').last().boundingBox();
      if (bar === null || history === null || last === null) throw new Error('no bar');
      expect(history.y + history.height).toBeLessThanOrEqual(bar.y);
      expect(last.y + last.height).toBeLessThanOrEqual(bar.y);
      await page.mouse.wheel(0, -50_000);
    }
  }

  it('the item page in each state, light and dark: layout, viewer focus, Photo menu by keyboard', async () => {
    const s = await setUp(name);
    const page = await newPage();
    await login(page, s.email);

    // No photo, In stock.
    await open(page, s.companyId, s.ids.plain, 'Laminate film');
    await page.getByText('No photo yet').waitFor();
    const thumb = await page.getByTestId('photo-placeholder').boundingBox();
    // The item card's thumbnail (D-129): 76 px on phones, 128 px on desktop.
    expect(thumb?.width).toBe(name === 'phone' ? 76 : 128);
    expect(await page.getByRole('link', { name: /Where to order/ }).count()).toBe(0);
    await reviewShot(page, `item-${name}-no-photo`);
    await checkLayout(page);

    // Low stock with an order link; add a photo through the Photo menu, by keyboard.
    await open(page, s.companyId, s.ids.low, 'Black ink 700 ml');
    const menu = page.getByRole('button', { name: 'Photo options for Black ink 700 ml' });
    await menu.focus();
    await page.keyboard.press('Enter');
    await page.locator('[role="menuitem"]:focus', { hasText: 'Add photo' }).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('button:focus').and(menu).waitFor();
    await page
      .locator('input[type="file"][aria-label="Photo file"]')
      .setInputFiles({ name: 'ink.jpg', mimeType: 'image/jpeg', buffer: LANDSCAPE });
    await page.getByRole('status').filter({ hasText: 'Photo added.' }).waitFor({ timeout: 30_000 });
    const view = page.getByRole('button', { name: 'View the photo of Black ink 700 ml' });
    const box = await view.boundingBox();
    expect(box?.width).toBe(name === 'phone' ? 76 : 128);
    const stock = page.getByRole('region', { name: 'Stock', exact: true });
    await stock.getByRole('button', { name: 'Update' }).waitFor();
    // No order button on the item card (D-129): the link is in Details.
    expect(await stock.getByRole('link').count()).toBe(0);
    await page
      .getByRole('region', { name: 'Details' })
      .getByRole('link', { name: /^amazon\.ca/ })
      .waitFor();
    // The item's QR code (D-179 follow-up), drawn on the page; checkLayout covers its row and axe.
    await page
      .getByRole('region', { name: 'Details' })
      .getByRole('img', { name: /^QR code for Black ink 700 ml\./ })
      .waitFor();
    await reviewShot(page, `item-${name}-photo-low-order-link`);
    await checkLayout(page);

    // The viewer: focus stays inside on Tab; Escape closes and returns focus to the thumbnail.
    await view.click();
    const dialog = page.getByRole('dialog', { name: 'Photo of Black ink 700 ml' });
    await dialog.getByRole('img', { name: 'Black ink 700 ml' }).waitFor();
    // Opening moves focus inside (to Close).
    await dialog.locator('button:focus', { hasText: 'Close' }).waitFor();
    expect(await axeViolations(page)).toEqual([]);
    await reviewShot(page, `item-${name}-viewer`);
    // A native modal dialog: the page behind is inert, so Tab never reaches it. (From the last
    // control, Chrome may move on to its own toolbar, which isn't part of the page.)
    for (let i = 0; i < 4; i += 1) {
      await page.keyboard.press('Tab');
      const where = await page.evaluate(() => {
        const scope = globalThis as unknown as {
          document: {
            activeElement: { tagName: string; closest: (s: string) => unknown } | null;
            body: unknown;
          };
        };
        const active = scope.document.activeElement;
        if (active === null || active === scope.document.body) return 'none';
        return active.closest('dialog') !== null ? 'dialog' : active.tagName;
      });
      expect(['dialog', 'none']).toContain(where);
    }
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.locator('button:focus').and(view).waitFor();
    await view.click();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await page.locator('button:focus').and(view).waitFor();

    // Out of stock.
    await open(page, s.companyId, s.ids.out, 'Cyan ink 700 ml');
    await page
      .getByRole('region', { name: 'Details' })
      .getByRole('link', { name: /^amazon\.ca/ })
      .waitFor();
    await reviewShot(page, `item-${name}-out`);
    await checkLayout(page);

    // A long name and a long supplier name wrap inside their space.
    await open(page, s.companyId, s.ids.long, LONG_NAME);
    await page.getByText(LONG_SUPPLIER).waitFor();
    await reviewShot(page, `item-${name}-long-names`);
    await checkLayout(page);

    // Archived: no Photo menu, no Update; Restore for the manager.
    await open(page, s.companyId, s.ids.archived, 'Old toner');
    expect(await page.getByRole('button', { name: /Photo options/ }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Update' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Restore' }).waitFor();
    await reviewShot(page, `item-${name}-archived`);
    await checkLayout(page);

    // Dark mode.
    const dark = await newPage('dark');
    await login(dark, s.email);
    await open(dark, s.companyId, s.ids.low, 'Black ink 700 ml');
    await dark.getByRole('button', { name: 'View the photo of Black ink 700 ml' }).waitFor();
    await reviewShot(dark, `item-${name}-dark`);
    await checkLayout(dark);

    for (const list of blocked) expect(list).toEqual([]);
  }, 240_000);
});
