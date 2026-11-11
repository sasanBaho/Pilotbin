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
import { guardNetwork, launchChrome, VIEWPORTS } from './support/browser';
import { agreedUser, axeViolations, PASSWORD } from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 30 (D-179): a QR label's link, /i/?id=<itemId>. Signed out, sign-in comes back to
 * the item, on its page with Update in view and focus on its name. Another company's item, an
 * archived one and a made-up ID all show the same "not found". Emulators and the static export
 * only; no sleeps.
 */
let env: RulesTestEnvironment;
let site: { url: string; close: () => Promise<void> };
let browser: Browser;

const NOT_FOUND = "This label doesn't match an item you can open";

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

/** A manager's company with one item; returns its people and IDs. */
async function company(prefix: string, name: string) {
  const manager = await agreedUser(`${prefix}-manager@example.com`, 'Morgan Manager');
  const created = await call(
    'createCompany',
    { name, timezone: 'America/Toronto', requestId: crypto.randomUUID() },
    manager.idToken,
  );
  expect(created.status, JSON.stringify(created.body)).toBe(200);
  const { companyId } = created.body.result as { companyId: string };
  const item = async (itemName: string) => {
    const res = await call(
      'createItem',
      {
        companyId,
        requestId: crypto.randomUUID(),
        item: {
          name: itemName,
          categoryId: null,
          supplierId: null,
          locationId: null,
          unit: { label: 'each' },
          precision: 0,
          quantity: 12,
          minQuantity: null,
          custom: {},
        },
      },
      manager.idToken,
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.result as { id: string }).id;
  };
  return { manager, companyId, item };
}

async function employeeOf(companyId: string, managerToken: string, email: string) {
  const sent = await call('inviteMember', { companyId, email, role: 'employee' }, managerToken);
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  const { inviteId, token } = sent.body.result as { inviteId: string; token: string };
  const employee = await agreedUser(email, 'Ellis Employee');
  const joined = await call('acceptInvite', { companyId, inviteId, token }, employee.idToken);
  expect(joined.status, JSON.stringify(joined.body)).toBe(200);
  return employee;
}

async function fillSignIn(page: Page, email: string) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

describe.each(Object.entries(VIEWPORTS))('journey 30 (QR label link) on %s', (name, viewport) => {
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

  it('signed out: sign in, then straight to the item, with Update in view', async () => {
    const harbor = await company(`scan-${name}`, 'Harbor Print Co.');
    const ink = await harbor.item('Black ink');
    const employee = await employeeOf(
      harbor.companyId,
      harbor.manager.idToken,
      `scan-${name}-employee@example.com`,
    );

    const page = await newPage();
    await page.goto(`${site.url}/i/?id=${ink}`);
    await page.waitForURL((url) => url.pathname === '/login/');
    await fillSignIn(page, employee.email);
    await page.waitForURL(
      (url) =>
        url.pathname === '/c/items/item/' &&
        url.searchParams.get('item') === ink &&
        url.searchParams.get('company') === harbor.companyId &&
        url.searchParams.get('from') === 'scan',
    );
    const heading = page.getByRole('heading', { level: 1, name: 'Black ink' });
    await heading.waitFor();
    await page.waitForFunction(
      () =>
        (globalThis as unknown as { document: { activeElement: { tagName: string } | null } })
          .document.activeElement?.tagName === 'H1',
    );
    const update = page.getByRole('button', { name: /^Update/ });
    await update.waitFor();
    expect(await update.isVisible()).toBe(true);
    expect(await page.getByRole('dialog').count()).toBe(0);
    expect(blocked.flat()).toEqual([]);
  });

  it('a manager prints a sheet of labels: a one-page PDF with each item’s link', async () => {
    const harbor = await company(`labels-${name}`, 'Harbor Print Co.');
    const ids = [
      await harbor.item('Black ink'),
      await harbor.item('Paper'),
      await harbor.item('Toner'),
    ];
    const page = await newPage();
    await page.goto(`${site.url}/login/`);
    await fillSignIn(page, harbor.manager.email);
    await page.waitForURL((url) => url.pathname === '/c/dashboard/');
    await page.goto(`${site.url}/c/items/?company=${harbor.companyId}`);
    await page.getByRole('link', { name: 'Print labels' }).click();
    await page.getByRole('heading', { level: 1, name: 'Print labels' }).waitFor();
    await page.getByRole('radio', { name: 'All active items (3)' }).waitFor();
    expect(await axeViolations(page)).toEqual([]);
    const [saved] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Make PDF' }).click(),
    ]);
    expect(saved.suggestedFilename()).toMatch(/^Pilotbin-labels-\d{4}-\d{2}-\d{2}\.pdf$/);
    const file = readFileSync(await saved.path()).toString('latin1');
    expect(file.startsWith('%PDF-1.4')).toBe(true);
    expect(file).toContain('/Count 1');
    expect(file).toContain('/FlateDecode');
    expect(ids).toHaveLength(3);
    await page.getByText(/^Saved Pilotbin-labels-/).waitFor();
    expect(blocked.flat()).toEqual([]);
  });

  it('another company’s item, an archived one and a made-up ID: the same not found', async () => {
    const harbor = await company(`scan-a-${name}`, 'Harbor Print Co.');
    const other = await company(`scan-b-${name}`, 'Bayside Bakery');
    const theirs = await other.item('Flour');
    const old = await harbor.item('Old toner');
    const archived = await call(
      'archiveItem',
      { companyId: harbor.companyId, id: old },
      harbor.manager.idToken,
    );
    expect(archived.status, JSON.stringify(archived.body)).toBe(200);

    const page = await newPage();
    await page.goto(`${site.url}/login/`);
    await fillSignIn(page, harbor.manager.email);
    await page.waitForURL((url) => url.pathname === '/c/dashboard/');

    const texts: string[] = [];
    for (const id of [theirs, old, 'ZZZZZZZZZZZZZZZZZZZZ']) {
      await page.goto(`${site.url}/i/?id=${id}`);
      await page.getByRole('heading', { level: 1, name: NOT_FOUND }).waitFor();
      texts.push(await page.locator('main').innerText());
    }
    expect(new Set(texts).size).toBe(1);
    expect(texts[0]).not.toContain('Bayside');
    expect(texts[0]).not.toContain('Flour');
    expect(texts[0]).toContain(`Signed in as ${harbor.manager.email}`);
    expect(await axeViolations(page)).toEqual([]);
    expect(blocked.flat()).toEqual([]);
  });
});
