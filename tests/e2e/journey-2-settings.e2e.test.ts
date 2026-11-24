import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, Timestamp, updateDoc, type DocumentData } from 'firebase/firestore';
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
  signIn,
  openSection,
  openSettingsTab,
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 2, settings part (TEST_STRATEGY §9, D-068 §5–§6, D-070): a manager edits stock and
 * follow-up timing; the same manager on a second device causes a real conflict (same section)
 * and a silent rebase (another section); then the trial banner, read-only (settings and invites
 * off, revoke and remove still on) and the suspended screen. Real browser, real static export,
 * test emulators only; no sleeps.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const CONFLICT = 'Another manager changed this while you were editing.';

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

async function adminRead(path: string): Promise<DocumentData | undefined> {
  let data: DocumentData | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, path))).data();
  });
  return data;
}

/** Changes the subscription the way billing or an operator would (server-written only). */
async function setSubscription(companyId: string, fields: DocumentData): Promise<void> {
  await asAdmin(env, async (db) => {
    await updateDoc(doc(db, `companies/${companyId}/billing/subscription`), fields);
  });
}

/** POSTs to one callable from this page, counted as they leave the browser. */
function countCalls(page: Page, callable: string): () => number {
  let calls = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith(`/${callable}`)) {
      calls += 1;
    }
  });
  return () => calls;
}

async function openSettings(page: Page): Promise<void> {
  // On phones Settings is in More (D-117).
  await openSection(page, 'Settings');
  await page.getByRole('heading', { level: 1, name: 'Settings' }).waitFor();
  await page.getByLabel('Company name').waitFor();
}

describe.each(Object.entries(VIEWPORTS))('journey 2 (settings) on %s', (name, viewport) => {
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

  it('default units, stock and follow-up in days; a conflict on the same section; a silent rebase across sections', async () => {
    const email = `settings-${name}@example.com`;
    const a = await newPage();
    const { companyId } = await managerWithCompany(a, site.url, email, 'Maple Hardware');
    const companyPath = `companies/${companyId}`;
    await openSettings(a);
    expect(await axeViolations(a)).toEqual([]);
    const [scrollWidth, clientWidth] = await pageWidths(a);
    expect(scrollWidth).toBe(clientWidth);

    // No Units section (D-070); a new company starts with the eight default units.
    expect(await a.getByRole('region', { name: 'Units' }).count()).toBe(0);
    expect(await a.getByLabel(/Phone|Address/).count()).toBe(0);
    const units = (
      (await adminRead(companyPath))?.['settings'] as {
        units: Array<{ label: string; precision: number }>;
      }
    ).units;
    expect(units.map((u) => `${u.label}:${String(u.precision)}`)).toEqual([
      'each:0',
      'pair:0',
      'box:0',
      'pack:0',
      'case:0',
      'roll:0',
      'kg:3',
      'litre:2',
    ]);

    // Whole days only: 0 is refused in the browser, and going straight from the field to Save
    // still lands the click (the error appears from Save itself).
    const settingsCalls = countCalls(a, 'updateCompanySettings');
    // One section at a time (2026-11-16): the menu opens Stock and follow-ups.
    await openSettingsTab(a, 'Stock and follow-ups');
    const followUp = a.getByRole('region', { name: 'Stock and follow-ups' });
    const between = followUp.getByLabel('Days between follow-ups');
    await between.fill('0');
    await followUp.getByRole('button', { name: 'Save' }).click();
    await followUp.getByText('Enter a whole number from 1 to 30.').waitFor();
    expect(await between.getAttribute('aria-invalid')).toBe('true');
    expect(settingsCalls()).toBe(0);
    expect(await axeViolations(a)).toEqual([]);
    await between.fill('1');

    // Stock: the switch.
    const stock = a.getByRole('region', { name: 'Stock and follow-ups' });
    // Clicked where a person clicks: the visible label (the input itself is visually hidden).
    await stock.getByText('Allow stock to go below zero').click();
    expect(
      await stock.getByRole('switch', { name: 'Allow stock to go below zero' }).isChecked(),
    ).toBe(true);
    await stock.getByRole('button', { name: 'Save' }).click();
    await stock.getByText('Saved.').waitFor();
    expect(
      ((await adminRead(companyPath))?.['settings'] as { allowNegativeStock: boolean })
        .allowNegativeStock,
    ).toBe(true);

    // The same manager on a second device.
    const b = await newPage();
    await signIn(b, site.url, email);
    await openSettings(b);

    // Conflict: both edit the name; B saves first.
    await openSettingsTab(a, 'Company');
    await a.getByLabel('Company name').fill('Maple Hardware East');
    await b.getByLabel('Company name').fill('Maple Hardware West');
    const bProfile = b.getByRole('region', { name: 'Company', exact: true });
    await bProfile.getByRole('button', { name: 'Save' }).click();
    await bProfile.getByText('Saved.').waitFor();
    const aProfile = a.getByRole('region', { name: 'Company', exact: true });
    await aProfile.getByRole('button', { name: 'Save' }).click();
    await aProfile.getByRole('heading', { name: CONFLICT }).waitFor();
    await aProfile.getByText('Name: Maple Hardware West').waitFor();
    await aProfile.getByText('Name: Maple Hardware East').waitFor();
    expect(await axeViolations(a)).toEqual([]);
    expect((await adminRead(companyPath))?.['name']).toBe('Maple Hardware West');
    await aProfile.getByRole('button', { name: 'Save mine anyway' }).click();
    await aProfile.getByText('Saved.').waitFor();
    expect((await adminRead(companyPath))?.['name']).toBe('Maple Hardware East');

    // Silent rebase: A edits follow-up timing, B saves the profile, A's save still goes through.
    await openSettingsTab(a, 'Stock and follow-ups');
    const aFollowUp = a.getByRole('region', { name: 'Stock and follow-ups' });
    await aFollowUp.getByLabel('Days between follow-ups').fill('3');
    await b.getByLabel('Company name').waitFor();
    await bProfile.getByLabel('Time zone').selectOption('America/Vancouver');
    await bProfile.getByRole('button', { name: 'Save' }).click();
    await bProfile.getByText('Saved.').waitFor();
    const versionBefore = (await adminRead(companyPath))?.['version'] as number;
    const followUpCalls = settingsCalls();
    await aFollowUp.getByRole('button', { name: 'Save' }).click();
    await aFollowUp.getByText('Saved.').waitFor();
    expect(await a.getByRole('heading', { name: CONFLICT }).count()).toBe(0);
    // Stale base version first, then one retry with the server's version.
    expect(settingsCalls() - followUpCalls).toBe(2);
    const after = await adminRead(companyPath);
    expect(after?.['version']).toBe(versionBefore + 1);
    expect(
      (after?.['settings'] as { followUp: { minDaysBetween: number } }).followUp.minDaysBetween,
    ).toBe(3);
    expect(after?.['timezone']).toBe('America/Vancouver');
    expect(after?.['name']).toBe('Maple Hardware East');

    for (const list of blocked) expect(list).toEqual([]);
  }, 180_000);

  it('trial banner, then read-only (settings and invites off; revoke and remove on), then suspended', async () => {
    const manager = await newPage();
    const { companyId } = await managerWithCompany(
      manager,
      site.url,
      `owner-${name}@example.com`,
      'Lakeside Cafe',
    );
    await openSection(manager, 'Members');
    await manager.getByRole('heading', { level: 1, name: 'Members' }).waitFor();
    const employee = await newPage();
    await inviteAndAccept(manager, employee, `staff-${name}@example.com`, 'Sky Staff');
    // A pending invite to revoke later.
    await manager.getByLabel('Email').fill(`later-${name}@example.com`);
    await manager.getByRole('button', { name: 'Create invite link' }).click();
    await manager.getByRole('button', { name: 'Copy link' }).click();
    await manager.getByRole('button', { name: 'Done' }).click();

    // Trial ending in 3 days: the neutral banner on every /c page (wording: owner, 2026-11-18).
    await setSubscription(companyId, {
      trialEndsAt: Timestamp.fromMillis(Date.now() + 3 * DAY_MS),
    });
    await manager.reload();
    await openSettings(manager);
    const banner = manager.getByRole('status').filter({ hasText: 'Free trial · Your trial ends' });
    await banner.waitFor();
    expect(await banner.innerText()).toMatch(/· 3 days left\./);
    expect(await banner.innerText()).not.toMatch(/Contact us/);
    expect(await axeViolations(manager)).toEqual([]);

    // Trial over: read-only.
    await setSubscription(companyId, { trialEndsAt: Timestamp.fromMillis(Date.now() - 60_000) });
    await manager.reload();
    await manager.getByText('Your trial has ended.').first().waitFor();
    await manager.getByLabel('Company name').waitFor();
    expect(await manager.getByRole('button', { name: 'Save' }).count()).toBe(0);
    for (const field of await manager.locator('main').getByRole('textbox').all()) {
      expect(await field.isDisabled()).toBe(true);
    }
    expect(await axeViolations(manager)).toEqual([]);
    // Every switch is off: Stock's and the six in What employees can do (D-135, D-136), each in
    // its own section (one at a time since 2026-11-16).
    for (const [tab, count] of [
      ['Stock and follow-ups', 1],
      ['Employees', 6],
    ] as const) {
      await openSettingsTab(manager, tab);
      const switches = await manager.getByRole('switch').all();
      expect(switches).toHaveLength(count);
      for (const toggle of switches) expect(await toggle.isDisabled()).toBe(true);
      expect(await manager.getByRole('button', { name: 'Save' }).count()).toBe(0);
    }
    expect(await axeViolations(manager)).toEqual([]);

    // A page opened from the frame (D-206): the shell reads the entitlement again, and while that
    // read is pending the read-only state on show stays: writes never turn on in between.
    let releaseReread: () => void = () => undefined;
    const reread = new Promise<void>((resolve) => {
      releaseReread = resolve;
    });
    let rereads = 0;
    await manager.route('**/getEntitlement', async (route) => {
      // The browser's CORS preflight goes through; the call itself is held.
      if (route.request().method() !== 'POST') {
        await route.continue();
        return;
      }
      rereads += 1;
      await reread;
      await route.continue();
    });
    await openSection(manager, 'Members');
    await manager.getByRole('heading', { level: 1, name: 'Members' }).waitFor();
    await expect.poll(() => rereads).toBe(1);
    expect(await manager.getByRole('button', { name: 'Create invite link' }).isDisabled()).toBe(
      true,
    );
    const answered = manager.waitForResponse(
      (response) =>
        response.url().endsWith('/getEntitlement') && response.request().method() === 'POST',
    );
    releaseReread();
    await answered;
    await manager.unroute('**/getEntitlement');

    // A page load (D-068): hold the entitlement read; the page renders first, and while the read
    // is pending writes stay on (the server would still refuse them). Release it, then wait for
    // the read-only state itself before checking what it turns off. No sleeps.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await manager.route('**/getEntitlement', async (route) => {
      await held;
      await route.continue();
    });
    await manager.goto(`${site.url}/c/members/?company=${companyId}`);
    await manager.getByRole('heading', { level: 1, name: 'Members' }).waitFor();
    const createLink = manager.getByRole('button', { name: 'Create invite link' });
    expect(await createLink.isDisabled()).toBe(false);
    release();
    await manager
      .locator('main')
      .getByRole('alert')
      .filter({ hasText: 'Your trial has ended, so changes are turned off.' })
      .waitFor();
    await manager.unroute('**/getEntitlement');
    expect(await manager.getByRole('button', { name: 'Create invite link' }).isDisabled()).toBe(
      true,
    );
    const staff = manager.locator('li', { hasText: 'Sky Staff' });
    expect(await staff.getByRole('button', { name: 'Make manager' }).isDisabled()).toBe(true);
    expect(await axeViolations(manager)).toEqual([]);
    await manager.getByRole('button', { name: 'Revoke' }).click();
    await manager
      .getByRole('dialog', { name: `Revoke the invite for later-${name}@example.com?` })
      .getByRole('button', { name: 'Revoke invite' })
      .click();
    await manager.getByText('Invite revoked.').waitFor();
    await staff.getByRole('button', { name: 'Remove' }).click();
    await manager
      .getByRole('dialog', { name: 'Remove Sky Staff?' })
      .getByRole('button', { name: 'Remove' })
      .click();
    await manager.getByText('Sky Staff was removed.').waitFor();

    // Suspended: the settings page is replaced by the suspended screen; members stays.
    await setSubscription(companyId, { status: 'suspended' });
    await manager.goto(`${site.url}/c/settings/?company=${companyId}`);
    await manager.getByRole('heading', { name: 'Access to Lakeside Cafe is suspended' }).waitFor();
    expect(await manager.getByLabel('Company name').count()).toBe(0);
    // Nobody leaves from here (D-102).
    expect(await manager.getByRole('button', { name: /Leave/ }).count()).toBe(0);
    expect(await axeViolations(manager)).toEqual([]);
    await manager.getByRole('link', { name: 'Manage members' }).click();
    await manager.getByRole('heading', { level: 1, name: 'Members' }).waitFor();

    for (const list of blocked) expect(list).toEqual([]);
  }, 180_000);
});
