import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, Timestamp } from 'firebase/firestore';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asAdmin } from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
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
  axeViolations,
  inviteAndAccept,
  managerWithCompany,
  pageWidths,
  openSection,
  openSettingsTab,
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 2, Activity part (D-069 task 6): a manager's own actions appear in the Activity
 * log in order, newest first; 30 seeded entries (with tied timestamps across the page boundary)
 * page through "Load older entries" with no repeats or gaps; an employee gets the notice. Real
 * browser, real static export, test emulators only; no sleeps.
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
const list = (page: Page) => page.getByRole('region', { name: 'Activity, newest first' });
/** The sentence of each row, in the order shown. */
const sentences = async (page: Page) =>
  (await list(page).getByRole('listitem').locator('p').allInnerTexts()).map((t) => t.trim());

async function openActivity(page: Page): Promise<void> {
  await nav(page).getByRole('link', { name: 'Activity' }).click();
  await page.getByRole('heading', { level: 1, name: 'Activity' }).waitFor();
}

describe.each(Object.entries(VIEWPORTS))('journey 2 (activity) on %s', (name, viewport) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  let blocked: string[][] = [];

  async function newPage(): Promise<Page> {
    const context = await browser.newContext({ viewport });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: site.url });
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

  it("the manager's own actions, newest first, in plain sentences", async () => {
    const manager = await newPage();
    await managerWithCompany(manager, site.url, `owner-${name}@example.com`, 'Harbour Supply');
    const invitee = `pat-${name}@example.com`;

    // Rename, and allow negative stock.
    await openSection(manager, 'Settings');
    const profile = manager.getByRole('region', { name: 'Company', exact: true });
    await profile.getByLabel('Company name').fill('Harbour Supply Co');
    await profile.getByRole('button', { name: 'Save' }).click();
    await profile.getByText('Saved.').waitFor();
    await openSettingsTab(manager, 'Stock and follow-ups');
    const stock = manager.getByRole('region', { name: 'Stock and follow-ups' });
    await stock.getByText('Allow stock to go below zero').click();
    await stock.getByRole('button', { name: 'Save' }).click();
    await stock.getByText('Saved.').waitFor();

    // Invite, then revoke.
    await openSection(manager, 'Members');
    await manager.getByLabel('Email').fill(invitee);
    await manager.getByRole('button', { name: 'Create invite link' }).click();
    await manager.getByRole('button', { name: 'Copy link' }).click();
    await manager.getByRole('button', { name: 'Done' }).click();
    await manager.getByRole('button', { name: 'Revoke' }).click();
    await manager
      .getByRole('dialog', { name: `Revoke the invite for ${invitee}?` })
      .getByRole('button', { name: 'Revoke invite' })
      .click();
    await manager.getByText('Invite revoked.').waitFor();

    await openActivity(manager);
    await list(manager).waitFor();
    expect(await sentences(manager)).toEqual([
      `Morgan Manager revoked the invite for ${invitee}`,
      `Morgan Manager invited ${invitee} as an employee`,
      'Morgan Manager allowed stock to go below zero',
      'Morgan Manager renamed the company from “Harbour Supply” to “Harbour Supply Co”',
      'Morgan Manager created the company (30-day free trial)',
    ]);
    await manager.getByText("That's everything.").waitFor();
    expect(await manager.getByRole('button', { name: 'Load older entries' }).count()).toBe(0);
    const [scrollWidth, clientWidth] = await pageWidths(manager);
    expect(scrollWidth).toBe(clientWidth);
    expect(await axeViolations(manager)).toEqual([]);

    for (const list of blocked) expect(list).toEqual([]);
  }, 120_000);

  it('31 entries page through Load older entries: no repeats, no gaps, then Refresh', async () => {
    const manager = await newPage();
    const { companyId } = await managerWithCompany(
      manager,
      site.url,
      `pager-${name}@example.com`,
      'Paging Co',
    );
    // 30 entries a day ago; the last 12 share one timestamp so the page boundary (25, with the
    // company's own "created" entry on top) falls inside the tie.
    const base = Date.now() - 24 * 60 * 60 * 1000;
    await asAdmin(env, async (db) => {
      for (let n = 0; n < 30; n += 1) {
        const id = `s${((n * 7919) % 1000).toString().padStart(3, '0')}n${String(n)}`;
        await setDoc(doc(db, `companies/${companyId}/auditLog/${id}`), {
          action: 'test.seeded',
          actorType: 'user',
          actorName: 'Seeder',
          summary: `Seeded entry ${String(n)}`,
          metadata: {},
          requestId: '8f14e45f-ceea-467a-9575-0a0a0a0a0a0a',
          createdAt: Timestamp.fromMillis(n < 18 ? base - n * 60_000 : base - 18 * 60_000),
        });
      }
    });

    await openActivity(manager);
    await list(manager).waitFor();
    const first = await sentences(manager);
    expect(first).toHaveLength(25);
    expect(first[0]).toBe('Morgan Manager created the company (30-day free trial)');
    expect(await axeViolations(manager)).toEqual([]);

    await manager.getByRole('button', { name: 'Load older entries' }).click();
    await manager.getByText("That's everything.").waitFor();
    const all = await sentences(manager);
    expect(all).toHaveLength(31);
    const seeded = all.slice(1).map((s) => /^Seeded entry (\d+) · by Seeder$/.exec(s)?.[1]);
    expect(new Set(seeded).size).toBe(30);
    expect(seeded.map(Number).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 30 }, (_, n) => n),
    );
    // Newest first: entries 0–17 in order, then the tied 18–29.
    expect(seeded.slice(0, 18).map(Number)).toEqual(Array.from({ length: 18 }, (_, n) => n));
    expect(await manager.getByRole('button', { name: 'Load older entries' }).count()).toBe(0);
    expect(await axeViolations(manager)).toEqual([]);

    // Refresh: back to the newest 25.
    await manager.getByRole('button', { name: 'Refresh' }).click();
    await manager.getByRole('button', { name: 'Load older entries' }).waitFor();
    expect(await sentences(manager)).toEqual(first);

    for (const list of blocked) expect(list).toEqual([]);
  }, 120_000);

  it('an employee has no Activity link and gets the notice on the page', async () => {
    const manager = await newPage();
    const { companyId } = await managerWithCompany(
      manager,
      site.url,
      `boss-${name}@example.com`,
      'Notice Co',
    );
    await openSection(manager, 'Members');
    const employee = await newPage();
    await inviteAndAccept(manager, employee, `staff-${name}@example.com`, 'Sam Staff');
    await employee.getByRole('link', { name: /^Open / }).click();
    await nav(employee).getByRole('link', { name: 'Items' }).waitFor();
    // Tools (D-191): Restock under the sidebar's closed Tools entry; on phones it is in More.
    expect(await nav(employee).getByRole('link').allInnerTexts()).toEqual([
      'Home',
      'Items',
      'Scan',
    ]);

    await employee.goto(`${site.url}/c/activity/?company=${companyId}`);
    await employee.getByText('Only managers can see the activity log.').waitFor();
    expect(await list(employee).count()).toBe(0);
    expect(await employee.getByRole('button', { name: 'Refresh' }).count()).toBe(0);
    expect(await axeViolations(employee)).toEqual([]);

    for (const list of blocked) expect(list).toEqual([]);
  }, 120_000);
});
