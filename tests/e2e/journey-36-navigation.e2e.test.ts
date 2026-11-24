import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import type { Browser, BrowserContext, Page, Route } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { clearAuth } from '../support/auth-emulator';
import { seedConfig } from '../support/config';
import {
  assertProjectIsDemo,
  emulators,
  PROJECT_ID,
  readRepoFile,
  REPO_ROOT,
} from '../support/emulators';
import { guardNetwork, launchChrome } from './support/browser';
import { managerWithCompany, openSection } from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 36: moving between a company's pages keeps the app running (D-206). The bar's and
 * the sidebar's entries, the phone's Tools menu and the account menu open their page inside the
 * running app: no new document, so no sign-in check, no new Firestore connection and no
 * full-screen "Loading…". The sign-in check is held here for 15 seconds, as a stalled connection
 * holds it: a reload waits for it, a tab switch never does. The shell still reads the entitlement
 * again for each page (D-117). Real browser, real export, emulators.
 */
const VIEWPORTS = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false },
} as const;

/** How long the sign-in check is held: a stalled connection's 10 to 20 seconds. */
const HOLD_MS = 15_000;
/** A tab switch must be well under the hold; on a healthy machine it takes a fraction of this. */
const SWITCH_MS = 5_000;

const AUTH = `http://${emulators.auth.host}:${String(emulators.auth.port)}`;
const FUNCTIONS = `http://${emulators.functions.host}:${String(emulators.functions.port)}`;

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

/** Runs in the page (the test tsconfig has no DOM types, hence the casts). */
type Scope = {
  __kept?: boolean;
  __sawLoading?: boolean;
  document: { querySelector: (s: string) => unknown; body: unknown };
  MutationObserver: new (callback: () => void) => {
    observe: (target: unknown, options: object) => void;
  };
};

/**
 * Marks this document, and records whether the full-screen loading screen (`main[aria-busy]`,
 * only ever the access screens' LoadingScreen) shows from now on. A reload loses both.
 */
async function markDocument(page: Page): Promise<void> {
  await page.evaluate(() => {
    const scope = globalThis as unknown as Scope;
    scope.__kept = true;
    scope.__sawLoading = false;
    new scope.MutationObserver(() => {
      if (scope.document.querySelector('main[aria-busy="true"]') !== null) {
        scope.__sawLoading = true;
      }
    }).observe(scope.document.body, { childList: true, subtree: true });
  });
}

/** The same document as when marked, and no full-screen "Loading…" since. */
async function sameDocument(page: Page): Promise<{ kept: boolean; sawLoading: boolean }> {
  return page.evaluate(() => {
    const scope = globalThis as unknown as Scope;
    return { kept: scope.__kept === true, sawLoading: scope.__sawLoading !== false };
  });
}

describe.each(Object.entries(VIEWPORTS))('journey 36 (navigation, D-206) at %s', (name, device) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  let blocked: string[][] = [];

  async function newPage(): Promise<Page> {
    const context = await browser.newContext(device);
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
          path: `${REPO_ROOT}coverage/e2e/journey-36-${name}-${String(i)}.png`,
          fullPage: true,
        });
      }
    }
    for (const context of contexts.splice(0)) await context.close();
    pages.length = 0;
  });

  it('tab switches stay in the running app, even while the sign-in check is stalled', async () => {
    const page = await newPage();
    await managerWithCompany(page, site.url, `nav-${name}@example.com`, 'Harbour Signs');
    const heading = (text: string) => page.getByRole('heading', { level: 1, name: text });
    await heading('Dashboard').waitFor();

    // The sign-in check a page load makes (Firebase Auth reloads the account as it starts), held
    // as a stalled connection holds it, and counted.
    let hold = true;
    let lookups = 0;
    await page.route(
      `${AUTH}/identitytoolkit.googleapis.com/v1/accounts:lookup**`,
      async (route) => {
        lookups += 1;
        if (hold) await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
        await route.continue().catch(() => undefined);
      },
    );
    // The entitlement, still read for each page (D-117, D-206).
    let entitlementReads = 0;
    await page.route(`${FUNCTIONS}/**/getEntitlement`, async (route: Route) => {
      if (route.request().method() === 'POST') entitlementReads += 1;
      await route.continue();
    });
    await markDocument(page);

    /**
     * Opens a page by `open`, timed until its heading shows; the document must be the same. A page
     * opened from the frame reads the entitlement once again (`reads`: 1), as its page load did.
     */
    async function switchTo(label: string, title: string, open: () => Promise<void>, reads = 1) {
      const before = entitlementReads;
      const start = Date.now();
      await open();
      await heading(title).waitFor();
      const took = Date.now() - start;
      expect(took, `${label}: ${String(took)} ms`).toBeLessThan(SWITCH_MS);
      expect(await sameDocument(page), label).toEqual({ kept: true, sawLoading: false });
      await expect
        .poll(() => entitlementReads, { message: `${label}: entitlement` })
        .toBe(before + reads);
    }

    await switchTo('Items', 'Items', () => openSection(page, 'Items'));
    await switchTo('Home', 'Dashboard', () => openSection(page, 'Home'));
    await switchTo('Activity', 'Activity', () => openSection(page, 'Activity'));
    // The account menu (D-204): Settings.
    await switchTo('Settings', 'Settings', () => openSection(page, 'Settings'));
    if (name === 'phone') {
      // The phone bar's Tools menu (D-204).
      await switchTo('Restock', 'Restock', async () => {
        await page
          .getByRole('navigation', { name: 'Company' })
          .getByRole('button', { name: 'Tools' })
          .click();
        await page.getByRole('menuitem', { name: 'Restock' }).click();
      });
    } else {
      // The sidebar's Tools group (D-191) and Catalog.
      await switchTo('Restock', 'Restock', async () => {
        const nav = page.getByRole('navigation', { name: 'Company' });
        await nav.getByRole('button', { name: 'Tools' }).click();
        await nav.getByRole('link', { name: 'Restock' }).click();
      });
      await switchTo('Catalog', 'Catalog', () => openSection(page, 'Catalog'));
    }
    // Back, as a person would: still the running app (not opened from the frame: no read).
    await switchTo(
      'Back',
      name === 'phone' ? 'Settings' : 'Restock',
      async () => {
        await page.goBack();
      },
      0,
    );
    expect(lookups, 'no sign-in check on any switch').toBe(0);

    // The control: a reload is a new document, so it does wait for the sign-in check.
    hold = false;
    await page.reload();
    await page.getByRole('navigation', { name: 'Company' }).waitFor();
    expect(lookups).toBeGreaterThan(0);
    expect(await sameDocument(page)).toEqual({ kept: false, sawLoading: true });
    expect(blocked.flat()).toEqual([]);
  });

  it('Settings with unsaved edits still asks before a tab switch (owner, 2026-11-16)', async () => {
    const page = await newPage();
    await managerWithCompany(page, site.url, `nav-guard-${name}@example.com`, 'Harbour Signs');
    await openSection(page, 'Settings');
    const field = page.getByLabel('Company name');
    await field.fill('Harbour Signs East');
    const asked: string[] = [];

    // Stay: the question is asked, the page and the edit stay.
    page.once('dialog', (dialog) => {
      asked.push(dialog.message());
      void dialog.dismiss();
    });
    await openSection(page, 'Home');
    await expect
      .poll(() => asked)
      .toEqual(['You have unsaved changes in Settings. Leave without saving them?']);
    // Time enough for a navigation that wrongly went ahead to show Home.
    await page.waitForTimeout(1_000);
    expect(await page.getByRole('heading', { level: 1, name: 'Dashboard' }).count()).toBe(0);
    await page.getByRole('heading', { level: 1, name: 'Settings' }).waitFor();
    expect(await field.inputValue()).toBe('Harbour Signs East');
    expect(new URL(page.url()).pathname).toBe('/c/settings/');

    // Leave: the same question, then Home, inside the running app.
    await markDocument(page);
    page.once('dialog', (dialog) => {
      asked.push(dialog.message());
      void dialog.accept();
    });
    await openSection(page, 'Home');
    await page.getByRole('heading', { level: 1, name: 'Dashboard' }).waitFor();
    expect(asked).toHaveLength(2);
    expect(await sameDocument(page)).toEqual({ kept: true, sawLoading: false });
    expect(blocked.flat()).toEqual([]);
  });
});
