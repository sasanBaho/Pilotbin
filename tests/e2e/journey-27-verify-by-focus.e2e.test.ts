import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import type { Browser, BrowserContext, Page } from 'playwright-core';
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
import { guardNetwork, launchChrome, VIEWPORTS } from './support/browser';
import { COMPANY_URL, PASSWORD, verifyInEmulator } from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 27 (D-170): the check-email page notices the verification by itself (D-108), with
 * no tap on "I've verified my email": the user verifies elsewhere and comes back to the tab
 * (a focus event). The ID token the tab holds still says unverified; the app must get a fresh
 * one before onboarding reads anything, or the rules refuse the memberships listener and the
 * page shows "Something went wrong" (the pilotbin-prod report). Emulators and the static export
 * only (scripts/run-e2e.mjs); no sleeps.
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

describe.each(Object.entries(VIEWPORTS))(
  'journey 27 (verified by focus) on %s',
  (name, viewport) => {
    let context: BrowserContext | undefined;
    let page: Page | undefined;
    let blocked: string[] = [];

    beforeEach(async () => {
      await env.clearFirestore();
      await clearAuth();
      await seedConfig(env);
      context = await browser.newContext({ viewport });
      blocked = await guardNetwork(context);
      page = await context.newPage();
    });

    afterEach(async (testContext) => {
      if (testContext.task.result?.state === 'fail' && page) {
        mkdirSync(`${REPO_ROOT}coverage/e2e`, { recursive: true });
        await page.screenshot({
          path: `${REPO_ROOT}coverage/e2e/${name}-${testContext.task.name.replace(/\W+/g, '-')}.png`,
          fullPage: true,
        });
      }
      await context?.close();
    });

    it('verified elsewhere, back to the tab with no tap: the create form, then a company', async () => {
      if (!page) throw new Error('no page');
      const email = `focus-${name}@example.com`;
      await page.goto(`${site.url}/signup/`);
      await page.getByLabel('Your name').fill('Fay Focus');
      await page.getByLabel('Email').fill(email);
      await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await page.getByRole('checkbox', { name: 'I agree to the Terms and Privacy Policy' }).check();
      await page.getByRole('button', { name: 'Create account' }).click();
      await page.waitForURL((url) => url.pathname === '/check-email/');
      await page.getByRole('button', { name: "I've verified my email" }).waitFor();

      // Verified in another app; the tab gets focus back. The button is never tapped.
      await verifyInEmulator(email);
      await page.evaluate(() => {
        const scope = globalThis as unknown as {
          dispatchEvent: (event: unknown) => boolean;
          Event: new (type: string) => unknown;
        };
        scope.dispatchEvent(new scope.Event('focus'));
      });
      await page.waitForURL((url) => url.pathname === '/onboarding/');

      // The create form, never the load error.
      const heading = page.getByRole('heading', { level: 1 });
      await heading
        .filter({ hasText: /^(Create your company|Something went wrong)$/ })
        .first()
        .waitFor();
      expect(await heading.first().textContent()).toBe('Create your company');

      // A reload keeps the fresh token: still the form.
      await page.reload();
      await page.getByRole('heading', { level: 1, name: 'Create your company' }).waitFor();
      expect(await page.getByText('Something went wrong').count()).toBe(0);

      await page.getByLabel('Company name').fill('Focus Hardware');
      await page.getByRole('button', { name: 'Create company' }).click();
      await page.waitForURL(COMPANY_URL);
      await page.getByRole('heading', { level: 1, name: 'Dashboard' }).waitFor();

      expect(blocked).toEqual([]);
    });
  },
);
