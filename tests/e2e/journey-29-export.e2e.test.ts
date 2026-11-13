import { mkdirSync, readFileSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, Timestamp, updateDoc } from 'firebase/firestore';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { readImportSheet } from '../../functions/src/features/imports/reader';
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
import { agreedUser, axeViolations, openItemTool, signIn } from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 29 (D-173): a manager exports the company's items, and stock history when asked,
 * to Excel; the browser saves the file the server built, and it reads back. Employees have no
 * Export. It still works once the trial has ended, and from the suspended screen. Emulators and
 * the static export only; no sleeps.
 */
let env: RulesTestEnvironment;
let site: { url: string; close: () => Promise<void> };
let browser: Browser;

const CAPS = { fileBytes: 10 * 1024 * 1024, rows: 5_000 };
const DAY = 86_400_000;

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

/** A manager with "Harbor Print Co." and two items (one with a cost), one changed with a note. */
async function company(name: string) {
  const manager = await agreedUser(`export-manager-${name}@example.com`, 'Morgan Manager');
  const created = await call(
    'createCompany',
    { name: 'Harbor Print Co.', timezone: 'America/Toronto', requestId: crypto.randomUUID() },
    manager.idToken,
  );
  expect(created.status, JSON.stringify(created.body)).toBe(200);
  const { companyId } = created.body.result as { companyId: string };
  const item = async (fields: Record<string, unknown>) => {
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
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.result as { id: string }).id;
  };
  const ink = await item({ name: 'Black ink', sku: 'INK-BK', quantity: 12, unitCost: 1250 });
  await item({ name: '=Gold foil', quantity: 3 });
  const adjusted = await call(
    'adjustStock',
    {
      companyId,
      itemId: ink,
      requestId: crypto.randomUUID(),
      mode: 'delta',
      delta: -2,
      note: 'Used on job 12',
    },
    manager.idToken,
  );
  expect(adjusted.status, JSON.stringify(adjusted.body)).toBe(200);
  return { manager, companyId };
}

/** Clicks the dialog's Export and returns the file the browser saved. */
async function download(page: Page): Promise<{ name: string; bytes: Buffer }> {
  const dialog = page.getByRole('dialog', { name: 'Export to Excel' });
  const [saved] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Export', exact: true }).click(),
  ]);
  return { name: saved.suggestedFilename(), bytes: readFileSync(await saved.path()) };
}

const cellsOf = async (bytes: Buffer, sheetName?: string) =>
  (
    await readImportSheet(bytes, {
      kind: 'xlsx',
      caps: CAPS,
      ...(sheetName === undefined ? {} : { sheetName }),
    })
  ).rows.map((r) => r.cells);

describe.each(Object.entries(VIEWPORTS))('journey 29 (Excel export) on %s', (name, viewport) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  let blocked: string[][] = [];

  async function newPage(): Promise<Page> {
    const context = await browser.newContext({ viewport, acceptDownloads: true });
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

  it('a manager exports items and a year of history; the saved file reads back', async () => {
    const { manager, companyId } = await company(name);
    const page = await newPage();
    await signIn(page, site.url, manager.email);
    await page.goto(`${site.url}/c/items/?company=${companyId}`);
    await page.getByRole('heading', { level: 1, name: 'Items' }).waitFor();
    await openItemTool(page, 'Export');
    const dialog = page.getByRole('dialog', { name: 'Export to Excel' });
    await dialog.waitFor();
    expect(await axeViolations(page)).toEqual([]);

    await dialog.getByRole('radio', { name: 'Current items and stock history' }).check();
    expect(await dialog.getByLabel('Period').inputValue()).toBe('12m');
    const file = await download(page);
    expect(file.name).toMatch(/^Pilotbin-Harbor-Print-Co-\d{4}-\d{2}-\d{2}\.xlsx$/);
    await page.getByText(`Saved ${file.name}.`).waitFor();

    const items = await cellsOf(file.bytes);
    expect(items.map((r) => r.slice(0, 3))).toEqual([
      ['Name', 'SKU', 'Quantity'],
      // Text that starts like a formula comes back as the text it is.
      ['=Gold foil', null, 3],
      ['Black ink', 'INK-BK', 10],
    ]);
    expect(items[2]?.[6]).toBe(12.5);
    const history = await cellsOf(file.bytes, 'Stock history');
    expect(history).toHaveLength(4);
    expect(history.some((r) => r[8] === 'Used on job 12')).toBe(true);
    expect(blocked.flat()).toEqual([]);
  });

  it('an employee has no Export', async () => {
    const { manager, companyId } = await company(name);
    const sent = await call(
      'inviteMember',
      { companyId, email: `export-employee-${name}@example.com`, role: 'employee' },
      manager.idToken,
    );
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const { inviteId, token } = sent.body.result as { inviteId: string; token: string };
    const employee = await agreedUser(`export-employee-${name}@example.com`, 'Ellis Employee');
    const joined = await call('acceptInvite', { companyId, inviteId, token }, employee.idToken);
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);

    const page = await newPage();
    await signIn(page, site.url, employee.email);
    await page.goto(`${site.url}/c/items/?company=${companyId}`);
    await page.getByRole('heading', { level: 1, name: 'Items' }).waitFor();
    // Item tools (D-184): Restock only, in the header (desktop) or the gear menu (phones).
    if (name === 'phone') {
      await page.getByRole('button', { name: 'Item tools' }).click();
      expect(
        await page.getByRole('menu', { name: 'Item tools' }).getByRole('menuitem').allInnerTexts(),
      ).toEqual(['Restock']);
    } else {
      await page.getByRole('main').getByRole('link', { name: 'Restock' }).waitFor();
      expect(
        await page.getByRole('main').getByRole('button', { name: 'Export', exact: true }).count(),
      ).toBe(0);
    }
    expect(
      await page
        .getByRole('navigation', { name: 'Company' })
        .getByRole('button', { name: 'Export', exact: true })
        .count(),
    ).toBe(0);
  });

  it('after the trial (read-only), and from the suspended screen, the manager still exports', async () => {
    const { manager, companyId } = await company(name);
    await asAdmin(env, async (db) => {
      await updateDoc(doc(db, `companies/${companyId}/billing/subscription`), {
        status: 'trial_expired',
        trialEndsAt: Timestamp.fromMillis(Date.now() - DAY),
      });
    });
    const page = await newPage();
    await signIn(page, site.url, manager.email);
    await page.goto(`${site.url}/c/items/?company=${companyId}`);
    await page.getByText('Your trial has ended.').first().waitFor();
    await openItemTool(page, 'Export');
    expect((await cellsOf((await download(page)).bytes)).length).toBe(3);

    await asAdmin(env, async (db) => {
      await updateDoc(doc(db, `companies/${companyId}/billing/subscription`), {
        status: 'suspended',
      });
    });
    await page.goto(`${site.url}/c/items/?company=${companyId}`);
    await page.getByRole('heading', { name: 'Access to Harbor Print Co. is suspended' }).waitFor();
    await page.getByRole('button', { name: 'Export to Excel' }).click();
    const file = await download(page);
    expect((await cellsOf(file.bytes)).length).toBe(3);
    await page.getByText(`Saved ${file.name}.`).waitFor();
    expect(blocked.flat()).toEqual([]);
  });
});
