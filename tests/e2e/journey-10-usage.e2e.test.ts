import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { usagePeriods } from '@pilotbin/shared';
import { doc, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asAdmin } from '../support/actors';
import { clearAuth, createUser, markEmailVerified } from '../support/auth-emulator';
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
import { axeViolations, pageWidths, PASSWORD, reviewShot } from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 10: the Usage card (D-101), at 390 px and 1280 px, light and dark. This month: uses
 * of 3 and 2, an add of 5, and the 3 corrected to 1 (all through the callables); last month: a
 * movement with usage seeded directly (the callables always stamp "now"). The card must read
 * Used 3 / Received 5 this month, Used 4 last month, and the year's totals; the corrections note
 * always; the "from" note for an item older than its usage. Real browser, real export, emulators.
 */
const VIEWPORTS = {
  phone: { width: 390, height: 844 },
  desktop: { width: 1280, height: 800 },
} as const;
const ZONE = 'America/Toronto';
const LONG_NOTE =
  'Two boxes went to the Harbourfront banner job and one was damaged in the delivery from the warehouse on Thursday afternoon, so the shelf count is lower than the order sheet';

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

async function setUp(name: string) {
  const email = `usage-${name}@example.com`;
  const manager = await markEmailVerified(await createUser(email, 'Morgan Manager'));
  const created = await call(
    'createCompany',
    { name: 'Harbor Print Co.', timezone: ZONE, requestId: crypto.randomUUID() },
    manager.idToken,
  );
  const companyId = (created.body.result as { companyId: string }).companyId;
  const as = async (callable: string, data: Record<string, unknown>) => {
    const res = await call(
      callable,
      { companyId, requestId: crypto.randomUUID(), ...data },
      manager.idToken,
    );
    expect(res.status, callable).toBe(200);
    return res.body.result as Record<string, unknown>;
  };
  const itemId = (
    await as('createItem', {
      item: {
        name: 'Black ink 700 ml',
        categoryId: null,
        supplierId: null,
        locationId: null,
        unit: { label: 'box' },
        precision: 0,
        quantity: 20,
        minQuantity: 4,
        custom: {},
      },
    })
  )['id'] as string;
  const adjust = (delta: number, note?: string) =>
    as('adjustStock', { itemId, mode: 'delta', delta, ...(note === undefined ? {} : { note }) });
  const used = (await adjust(-3, LONG_NOTE))['movementId'] as string;
  await adjust(-2);
  await adjust(5);
  await as('correctMovement', { movementId: used, intendedDelta: -1, note: 'Recounted.' });

  // Last month: a use of 4, with its usage, as a movement from then would have it.
  const lastMonth = usagePeriods(Date.now(), ZONE).lastMonth.from + 2 * 86_400_000;
  const at = Timestamp.fromMillis(lastMonth);
  await asAdmin(env, async (db) => {
    await setDoc(doc(db, `companies/${companyId}/stockMovements/mv_lastmonth`), {
      itemId,
      itemName: 'Black ink 700 ml',
      unit: 'box',
      previousQuantity: 24,
      newQuantity: 20,
      delta: -4,
      source: { type: 'manual' },
      mode: 'set',
      performedBy: manager.uid,
      performedByName: 'Morgan Manager',
      requestId: crypto.randomUUID(),
      usage: { at, used: 4, received: 0, countedLower: 0, countedHigher: 0 },
      createdAt: at,
    });
  });
  return { email, companyId, itemId };
}

describe.each(Object.entries(VIEWPORTS))('journey 10 (usage, D-101) at %s', (name, viewport) => {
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

  const usage = (page: Page) => page.getByRole('region', { name: 'Usage' });
  const row = async (page: Page, label: string) =>
    usage(page)
      .getByRole('row', { name: new RegExp(`^${label}`) })
      .getByRole('cell')
      .allInnerTexts();

  it('the card sums this month, last month and this year, corrections applied; light and dark', async () => {
    const s = await setUp(name);
    for (const scheme of ['light', 'dark'] as const) {
      const page = await newPage(scheme);
      await login(page, s.email);
      await page.goto(`${site.url}/c/items/item/?item=${s.itemId}&company=${s.companyId}`);
      await usage(page).getByText('3 box').first().waitFor();
      // This month: used 3 (corrected to 1) and 2 → 3; added 5. Last month: 4.
      // This year: 7 used (or 3 when last month was last year: January), 5 received.
      const january = new Date().getUTCMonth() === 0;
      expect(await row(page, 'Used')).toEqual(['3 box', '4 box', january ? '3 box' : '7 box']);
      expect(await row(page, 'Received')).toEqual(['5 box', '0 box', '5 box']);
      await usage(page).getByText('Earlier months can change when a correction is made.').waitFor();
      // A new item: usage counted from its creation, so no "from" note.
      expect(
        await usage(page)
          .getByText(/Usage counts changes from/)
          .count(),
      ).toBe(0);
      const [scrollWidth, clientWidth] = await pageWidths(page);
      expect(scrollWidth).toBe(clientWidth);
      expect(await axeViolations(page)).toEqual([]);
      await reviewShot(page, `usage-${name}-${scheme}`);
    }

    // An item older than usage: the note says from when.
    await asAdmin(env, async (db) => {
      await updateDoc(doc(db, `companies/${s.companyId}/items/${s.itemId}`), {
        createdAt: Timestamp.fromMillis(Date.UTC(2026, 0, 5)),
      });
    });
    const page = await newPage();
    await login(page, s.email);
    await page.goto(`${site.url}/c/items/item/?item=${s.itemId}&company=${s.companyId}`);
    await usage(page)
      .getByText(/^Usage counts changes from /)
      .waitFor();
    await reviewShot(page, `usage-${name}-from-note`);
    for (const list of blocked) expect(list).toEqual([]);
  }, 240_000);

  it('the card follows an Update made on the page', async () => {
    const s = await setUp(name);
    const page = await newPage();
    await login(page, s.email);
    await page.goto(`${site.url}/c/items/item/?item=${s.itemId}&company=${s.companyId}`);
    await usage(page).getByText('3 box').first().waitFor();
    await page.getByRole('button', { name: 'Update' }).click();
    const dialog = page.getByRole('dialog');
    // The item holds 22 (20 − 3 − 2 + 5, and the correction's +2): an Update to 19 uses 3.
    await dialog.getByLabel('Quantity').fill('19');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => (await row(page, 'Used'))[0]).toBe('6 box');
    for (const list of blocked) expect(list).toEqual([]);
  }, 120_000);
});
