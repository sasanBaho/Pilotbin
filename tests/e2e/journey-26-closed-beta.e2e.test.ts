import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDocs, setDoc, Timestamp } from 'firebase/firestore';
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
  COMPANY_URL,
  inviteAndAccept,
  openSection,
  pageWidths,
  reviewShot,
  signUpAndVerify,
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 26 (D-169): the closed beta. With featureFlags.companyCreation off, a stranger who
 * signs up gets the private beta message and the website's waitlist link instead of a company;
 * once their email is on the allowlist, the same screen creates it; an invited person joins while
 * it is closed. Emulators and the static export only (scripts/run-e2e.mjs); no sleeps.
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

/** What the beta-access command writes (its own tests cover the command itself). */
async function allow(email: string): Promise<void> {
  const id = createHash('sha256')
    .update(email.normalize('NFKC').trim().toLowerCase())
    .digest('hex');
  await asAdmin(env, async (db) => {
    await setDoc(doc(db, `betaAllowlist/${id}`), {
      email,
      addedAt: Timestamp.now(),
      addedBy: 'emulator',
    });
  });
}

async function companyCount(): Promise<number> {
  let count = 0;
  await asAdmin(env, async (db) => {
    count = (await getDocs(collection(db, 'companies'))).size;
  });
  return count;
}

describe.each(Object.entries(VIEWPORTS))('journey 26 (closed beta) on %s', (name, viewport) => {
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
    await seedConfig(env, { config: { featureFlags: { companyCreation: false } } });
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

  it('a stranger gets the private beta message; listed, the same screen creates the company', async () => {
    const email = `stranger-${name}@example.com`;
    const page = await newPage();
    await page.goto(`${site.url}/signup/`);
    await signUpAndVerify(page, 'Sam Stranger', email);
    await page.waitForURL((url) => url.pathname === '/onboarding/');

    await page.getByLabel('Company name').fill('Maple Hardware');
    await page.getByRole('button', { name: 'Create company' }).click();
    const status = page.getByRole('status').filter({ hasText: 'Pilotbin is in private beta' });
    await status.waitFor();
    expect(await page.getByLabel('Company name').count()).toBe(0);
    const waitlist = page.getByRole('link', { name: 'Join the waitlist' });
    expect(await waitlist.getAttribute('href')).toBe('https://www.pilotbin.com/#waitlist');
    expect(await page.locator('body').innerText()).not.toContain('SIGN_UP_CLOSED');
    expect(await companyCount()).toBe(0);
    expect(await axeViolations(page)).toEqual([]);
    const [scrollWidth, clientWidth] = await pageWidths(page);
    expect(scrollWidth).toBe(clientWidth);
    await reviewShot(page, `closed-beta-${name}-message`);

    // The owner adds them (beta-access --add … --apply); the same screen now creates it.
    await allow(email);
    await page.goto(`${site.url}/onboarding/`);
    await page.getByLabel('Company name').fill('Maple Hardware');
    await page.getByRole('button', { name: 'Create company' }).click();
    await page.waitForURL(COMPANY_URL);
    await page.getByRole('heading', { level: 1, name: 'Dashboard' }).waitFor();
    expect(await companyCount()).toBe(1);

    expect(blocked.flat()).toEqual([]);
  });

  it('an invited person joins while it is closed', async () => {
    const managerEmail = `manager-${name}@example.com`;
    await allow(managerEmail);
    const manager = await newPage();
    await manager.goto(`${site.url}/signup/`);
    await signUpAndVerify(manager, 'Morgan Manager', managerEmail);
    await manager.waitForURL((url) => url.pathname === '/onboarding/');
    await manager.getByLabel('Company name').fill('Harbor Print Co.');
    await manager.getByRole('button', { name: 'Create company' }).click();
    await manager.waitForURL(COMPANY_URL);
    await openSection(manager, 'Members');

    const invitee = await newPage();
    await inviteAndAccept(manager, invitee, `guest-${name}@example.com`, 'Gale Guest');
    expect(await companyCount()).toBe(1);

    expect(blocked.flat()).toEqual([]);
  });
});
