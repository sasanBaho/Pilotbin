import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, Timestamp } from 'firebase/firestore';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
import {
  agreedUser,
  axeViolations,
  openFromNav,
  openSection,
  pageWidths,
  PASSWORD,
  reviewShot,
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 6: the member list is for managers only (D-096). A manager has Members in the
 * navigation and sees the team. An employee has no Members link; opening the address anyway shows
 * only "Only managers can manage members.", and no member's name appears at any moment (watched
 * from before the page loads) and no read is refused (nothing is attempted). Promoted, the same
 * open page shows the team at once: the role still resolves from the member's own document.
 * Real browser, real export, test emulators.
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

async function setUp(name: string) {
  const managerEmail = `members-boss-${name}@example.com`;
  const employeeEmail = `members-staff-${name}@example.com`;
  const manager = await agreedUser(managerEmail, 'Morgan Manager');
  const employee = await agreedUser(employeeEmail, 'Erin Employee');
  const created = await call(
    'createCompany',
    { name: 'Harbor Print Co.', timezone: 'America/Toronto', requestId: crypto.randomUUID() },
    manager.idToken,
  );
  const companyId = (created.body.result as { companyId: string }).companyId;
  const joined = Timestamp.now();
  await asAdmin(env, async (db) => {
    await setDoc(doc(db, `companies/${companyId}/members/${employee.uid}`), {
      uid: employee.uid,
      email: employeeEmail,
      displayName: 'Erin Employee',
      role: 'employee',
      status: 'active',
      joinedAt: joined,
      invitedBy: manager.uid,
    });
    await setDoc(doc(db, `users/${employee.uid}/memberships/${companyId}`), {
      companyId,
      companyName: 'Harbor Print Co.',
      role: 'employee',
      status: 'active',
      joinedAt: joined,
    });
  });
  return { managerEmail, employeeEmail, companyId };
}

/**
 * From before the next page load: records whether a team member's name or email ever appears in
 * the page (a flash of the list), and every console message about refused permissions.
 */
async function watchForTeam(page: Page): Promise<{ seen: () => Promise<string[]> }> {
  const refusals: string[] = [];
  page.on('console', (message) => {
    if (/permission|insufficient/i.test(message.text())) refusals.push(message.text());
  });
  await page.addInitScript(() => {
    // Each added node's own text, as it was added: a list rendered and removed again before the
    // observer runs still counts (a page-wide text check at callback time would miss it).
    interface Added {
      textContent: string | null;
    }
    const scope = globalThis as unknown as {
      __teamSeen: string[];
      document: unknown;
      MutationObserver: new (
        callback: (records: Array<{ addedNodes: ArrayLike<Added> }>) => void,
      ) => { observe: (target: unknown, options: object) => void };
    };
    scope.__teamSeen = [];
    const record = (text: string) => {
      for (const needle of ['Morgan Manager', 'members-boss-', 'Team', 'Invite someone']) {
        if (text.includes(needle) && !scope.__teamSeen.includes(needle)) {
          scope.__teamSeen.push(needle);
        }
      }
    };
    new scope.MutationObserver((records) => {
      for (const { addedNodes } of records) {
        for (const node of Array.from(addedNodes)) record(node.textContent ?? '');
      }
      // The document itself: an init script runs before the root element exists.
    }).observe(scope.document, { childList: true, subtree: true });
  });
  return {
    seen: async () => [
      ...(await page.evaluate(
        () => (globalThis as unknown as { __teamSeen: string[] }).__teamSeen,
      )),
      ...refusals,
    ],
  };
}

describe.each(Object.entries(VIEWPORTS))('journey 6 (members, D-096) on %s', (name, viewport) => {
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

  it('a manager sees the team; an employee has no link and only the notice; promoted, the team appears', async () => {
    const s = await setUp(name);
    const manager = await newPage();
    await login(manager, s.managerEmail);
    await nav(manager).getByRole('link', { name: 'Home' }).waitFor();
    // Home first (D-117); on phones Members and Settings are in More.
    expect(await nav(manager).getByRole('link').allInnerTexts()).toEqual(
      name === 'phone'
        ? ['Home', 'Items', 'Scan', 'Activity']
        : [
            'Home',
            'Items',
            'Scan',
            'Catalog',
            'Activity',
            'Restock',
            'Import',
            'Print labels',
            'Members',
            'Settings',
          ],
    );
    await openSection(manager, 'Members');
    const team = manager.getByRole('region', { name: 'Team' });
    await team.getByText('Erin Employee').waitFor();
    await team.getByText(s.employeeEmail).waitFor();
    expect(await axeViolations(manager)).toEqual([]);
    await reviewShot(manager, `members-${name}-manager`);

    const employee = await newPage();
    await login(employee, s.employeeEmail);
    await nav(employee).getByRole('link', { name: 'Items' }).waitFor();
    // Tools (D-184): Restock in the sidebar; on phones it is in More.
    expect(await nav(employee).getByRole('link').allInnerTexts()).toEqual(
      name === 'phone' ? ['Home', 'Items', 'Scan'] : ['Home', 'Items', 'Scan', 'Restock'],
    );
    await reviewShot(employee, `members-${name}-employee-nav`);

    // The address typed in: the notice only, from the first paint on.
    const watch = await watchForTeam(employee);
    await employee.goto(`${site.url}/c/members/?company=${s.companyId}`);
    await employee.getByRole('heading', { level: 1, name: 'Members' }).waitFor();
    await employee.getByText('Only managers can manage members.').waitFor();
    const main = employee.locator('main');
    expect(await main.getByRole('button').count()).toBe(0);
    expect(await main.innerText()).not.toMatch(/Erin|Morgan|@example\.com|Leave/);
    // Tools (D-184): Restock in the sidebar; on phones it is in More.
    expect(await nav(employee).getByRole('link').allInnerTexts()).toEqual(
      name === 'phone' ? ['Home', 'Items', 'Scan'] : ['Home', 'Items', 'Scan', 'Restock'],
    );
    const [scrollWidth, clientWidth] = await pageWidths(employee);
    expect(scrollWidth).toBe(clientWidth);
    expect(await axeViolations(employee)).toEqual([]);
    await reviewShot(employee, `members-${name}-employee-notice`);
    expect(await watch.seen()).toEqual([]);

    // Promoted by the manager: the open page and the navigation follow the live member document.
    await manager
      .locator('li', { hasText: 'Erin Employee' })
      .getByRole('button', { name: 'Make manager' })
      .click();
    await manager
      .getByRole('dialog', { name: 'Make Erin Employee a manager?' })
      .getByRole('button', { name: 'Make manager' })
      .click();
    await manager.getByText('Erin Employee is now a manager.').waitFor();
    await employee.getByRole('region', { name: 'Team' }).getByText('Morgan Manager').waitFor();
    // Now a manager: Catalog opens from the navigation (in More on phones, D-179 §9).
    await openFromNav(employee, 'Catalog');
    await employee.getByRole('heading', { level: 1, name: 'Catalog' }).waitFor();

    for (const list of blocked) expect(list).toEqual([]);
  }, 120_000);
});
