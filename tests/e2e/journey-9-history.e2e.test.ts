import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { addDays, zonedDayKey, zonedDayStart, zonedWallTime } from '@pilotbin/shared';
import { doc, setDoc, Timestamp } from 'firebase/firestore';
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
 * E2E journey 9: an item's organised History (D-100), at 390 px and 1280 px, light and dark.
 * Back-dated movements and audit entries are seeded directly (the callables always stamp "now"):
 * today, yesterday and four days ago, by a manager and an employee, with a long note and a
 * correction. Day headings, the stock line, each chip, Only mine, a one-day range through the
 * Dates sheet, the employee's chips, axe, and no sideways scroll. Real browser, real export,
 * test emulators.
 */
const VIEWPORTS = {
  phone: { width: 390, height: 844 },
  desktop: { width: 1280, height: 800 },
} as const;
const ZONE = 'America/Toronto';
const LONG_NOTE =
  'Counted twice: the second box on the top shelf was opened for the front counter and half of it went to the Thursday print run for the Harbourfront banner order, so expect it to run out early';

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
  const managerEmail = `history-${name}@example.com`;
  const employeeEmail = `history-staff-${name}@example.com`;
  const manager = await markEmailVerified(await createUser(managerEmail, 'Morgan Manager'));
  const employee = await markEmailVerified(await createUser(employeeEmail, 'Erin Employee'));
  const created = await call(
    'createCompany',
    { name: 'Harbor Print Co.', timezone: ZONE, requestId: crypto.randomUUID() },
    manager.idToken,
  );
  const companyId = (created.body.result as { companyId: string }).companyId;
  const item = await call(
    'createItem',
    {
      companyId,
      requestId: crypto.randomUUID(),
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
    },
    manager.idToken,
  );
  const itemId = (item.body.result as { id: string }).id;
  // Calendar days in the company's zone, not now minus 24 hours: a day is 23 or 25 hours when the
  // clocks change, and just after midnight "now minus a minute" is yesterday.
  const now = Date.now();
  const today = zonedDayKey(now, ZONE);
  const yesterday = addDays(today, -1);
  const fourDaysAgo = addDays(today, -4);
  const at = (day: string, time: string) => zonedWallTime(day, time, ZONE);
  const todayStart = zonedDayStart(today, ZONE);
  const base = `companies/${companyId}`;
  const movement = (
    id: string,
    at: number,
    by: { uid: string; name: string },
    fields: Record<string, unknown>,
  ) =>
    asAdmin(env, (db) =>
      setDoc(doc(db, `${base}/stockMovements/${id}`), {
        itemId,
        itemName: 'Black ink 700 ml',
        unit: 'box',
        performedBy: by.uid,
        performedByName: by.name,
        requestId: crypto.randomUUID(),
        createdAt: Timestamp.fromMillis(at),
        ...fields,
      }),
    );
  const audit = (id: string, at: number, action: string, metadata: Record<string, unknown>) =>
    asAdmin(env, (db) =>
      setDoc(doc(db, `${base}/auditLog/${id}`), {
        action,
        actorType: 'user',
        actorUid: manager.uid,
        actorName: 'Morgan Manager',
        targetType: 'item',
        targetId: itemId,
        summary: 'Updated an item',
        metadata: { name: 'Black ink 700 ml', ...metadata },
        requestId: crypto.randomUUID(),
        createdAt: Timestamp.fromMillis(at),
      }),
    );
  const boss = { uid: manager.uid, name: 'Morgan Manager' };
  const staff = { uid: employee.uid, name: 'Erin Employee' };
  await asAdmin(env, async (db) => {
    await setDoc(doc(db, `${base}/members/${employee.uid}`), {
      uid: employee.uid,
      email: employeeEmail,
      displayName: 'Erin Employee',
      role: 'employee',
      status: 'active',
      joinedAt: Timestamp.now(),
      invitedBy: manager.uid,
    });
    await setDoc(doc(db, `users/${employee.uid}/memberships/${companyId}`), {
      companyId,
      companyName: 'Harbor Print Co.',
      role: 'employee',
      status: 'active',
      joinedAt: Timestamp.now(),
    });
  });
  // Four days ago: the employee used 3 (with a long note), the manager renamed nothing but
  // edited the description.
  await movement('mv_d4use', at(fourDaysAgo, '10:00'), staff, {
    previousQuantity: 20,
    newQuantity: 17,
    delta: -3,
    source: { type: 'manual' },
    mode: 'delta',
    note: LONG_NOTE,
  });
  await audit('au_d4edit', at(fourDaysAgo, '10:01'), 'item.updated', {
    changedFields: 'description',
  });
  // Yesterday: the manager added 5; a photo; the employee's Update to 21 (sent as a count, D-087).
  await movement('mv_d1add', at(yesterday, '10:00'), boss, {
    previousQuantity: 17,
    newQuantity: 22,
    delta: 5,
    source: { type: 'manual' },
    mode: 'delta',
  });
  await audit('au_d1photo', at(yesterday, '10:01'), 'item.photo_added', {});
  await movement('mv_d1count', at(yesterday, '10:02'), staff, {
    previousQuantity: 22,
    newQuantity: 21,
    delta: -1,
    source: { type: 'manual' },
    mode: 'set',
  });
  // Today: the manager corrects the employee's use (used 3 → used 2), between midnight and now.
  await movement('mv_d0fix', todayStart + Math.floor((now - todayStart) / 2), boss, {
    previousQuantity: 21,
    newQuantity: 22,
    delta: 1,
    source: { type: 'correction', refId: 'mv_d4use' },
    correctsMovementId: 'mv_d4use',
    note: 'Miscounted.',
  });
  return { managerEmail, employeeEmail, companyId, itemId, yesterday };
}

describe.each(Object.entries(VIEWPORTS))('journey 9 (History, D-100) at %s', (name, viewport) => {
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

  const history = (page: Page) => page.getByRole('region', { name: 'History' });
  const headings = (page: Page) => history(page).getByRole('heading', { level: 3 }).allInnerTexts();
  const chip = (page: Page, label: string) =>
    history(page).getByRole('group', { name: 'Show' }).getByRole('button', { name: label });

  async function settle(page: Page, count: number) {
    await page.waitForFunction((n) => {
      const scope = globalThis as unknown as {
        document: { querySelectorAll: (s: string) => { length: number } };
      };
      return scope.document.querySelectorAll('[data-entry-key]').length === n;
    }, count);
  }

  it('a manager: day headings, stock lines, every chip, Only mine and a date range; light and dark', async () => {
    const s = await setUp(name);
    for (const scheme of ['light', 'dark'] as const) {
      const page = await newPage(scheme);
      await login(page, s.managerEmail);
      await page.goto(`${site.url}/c/items/item/?item=${s.itemId}&company=${s.companyId}`);
      // All: the creation (audit), today's correction, yesterday's add, photo and count, and
      // four days ago the use and the edit: 7 (the initial movement is the creation entry).
      await settle(page, 7);
      const days = await headings(page);
      expect(days.slice(0, 2)).toEqual(['Today', 'Yesterday']);
      expect(days).toHaveLength(3);
      await history(page).getByText('−3 → 17 box').waitFor();
      await history(page).getByText('−1 → 21 box').waitFor();
      await history(page).getByText(LONG_NOTE, { exact: false }).waitFor();
      const [scrollWidth, clientWidth] = await pageWidths(page);
      expect(scrollWidth).toBe(clientWidth);
      expect(await axeViolations(page)).toEqual([]);
      await history(page).scrollIntoViewIfNeeded();
      await reviewShot(page, `history-${name}-${scheme}-manager-all`);
      if (scheme === 'dark') continue;

      await chip(page, 'Corrections').click();
      await settle(page, 1);
      expect(await chip(page, 'Corrections').getAttribute('aria-pressed')).toBe('true');
      await history(page).getByText('+1 → 22 box').waitFor();
      await reviewShot(page, `history-${name}-corrections`);
      await chip(page, 'Edits').click();
      await settle(page, 2); // the creation and the description edit
      await chip(page, 'Photos').click();
      await settle(page, 1);
      await chip(page, 'Stock changes').click();
      await settle(page, 4); // the initial movement, the use, the add, the count
      await history(page).getByText('Started at 20 box').waitFor();

      // Only mine (the manager): the initial movement and the add.
      await history(page).getByText('Only mine').click();
      await settle(page, 2);
      await history(page).getByText('Only mine').click();
      await settle(page, 4);

      // Yesterday only, through the Dates sheet: the add and the count.
      await history(page).getByRole('button', { name: 'Dates' }).click();
      const sheet = page.getByRole('dialog', { name: 'Dates' });
      await sheet.getByLabel('From').fill(s.yesterday);
      await sheet.getByLabel('To').fill(s.yesterday);
      expect(await axeViolations(page)).toEqual([]);
      await reviewShot(page, `history-${name}-dates`);
      await sheet.getByRole('button', { name: 'Show these dates' }).click();
      await settle(page, 2);
      expect(await headings(page)).toEqual(['Yesterday']);
      await reviewShot(page, `history-${name}-yesterday-stock`);
      await history(page).getByRole('button', { name: 'Remove the date range' }).click();
      await settle(page, 4);
    }
    for (const list of blocked) expect(list).toEqual([]);
  }, 240_000);

  it('an employee: everyone’s stock history, no Edits or Photos, Only mine', async () => {
    const s = await setUp(name);
    const page = await newPage();
    await login(page, s.employeeEmail);
    await page.goto(`${site.url}/c/items/item/?item=${s.itemId}&company=${s.companyId}`);
    // Movements only: the initial movement, the use, the add, the count, the correction.
    await settle(page, 5);
    expect(
      await history(page).getByRole('group', { name: 'Show' }).getByRole('button').allInnerTexts(),
    ).toEqual(['All', 'Stock changes', 'Restock', 'Corrections']);
    expect(await history(page).getByText('description').count()).toBe(0);
    await history(page).getByText('Only mine').click();
    await settle(page, 2); // her use and her count
    expect(await axeViolations(page)).toEqual([]);
    await reviewShot(page, `history-${name}-employee-mine`);
    for (const list of blocked) expect(list).toEqual([]);
  }, 120_000);
});
