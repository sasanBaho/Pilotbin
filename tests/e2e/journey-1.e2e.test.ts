import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, type DocumentData } from 'firebase/firestore';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asAdmin } from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { seedConfig, seededConfig } from '../support/config';
import {
  assertProjectIsDemo,
  emulators,
  PROJECT_ID,
  readRepoFile,
  REPO_ROOT,
} from '../support/emulators';
import { guardNetwork, launchChrome, VIEWPORTS } from './support/browser';
import { confirmVerified } from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 1 (TEST_STRATEGY §9), partial until the trial banner exists (Phase 2):
 * sign up → verify (emulator) → create company → land in the company. Real browser (system
 * Chrome), real static export, real emulators — never a cloud project (scripts/run-e2e.mjs).
 * No sleeps: every wait is for a URL, an element, or Firestore state.
 */

// axe-core is the web app's (D-038); reuse that copy rather than adding a dependency here.
const AXE = readRepoFile(
  createRequire(`${REPO_ROOT}apps/web/package.json`)
    .resolve('axe-core/axe.min.js')
    .slice(REPO_ROOT.length),
);
const AUTH = `http://${emulators.auth.host}:${String(emulators.auth.port)}`;
const OWNER = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };
const PASSWORD = 'correct-horse-battery';
const COMPANY_URL = /\/c\/dashboard\/\?company=[0-9a-f]{32}$/;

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

async function adminList(path: string): Promise<Array<{ id: string; data: DocumentData }>> {
  let docs: Array<{ id: string; data: DocumentData }> = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, path))).docs.map((d) => ({ id: d.id, data: d.data() }));
  });
  return docs;
}

/** Marks the account verified through the Auth emulator's admin API; no email is sent anywhere. */
async function verifyInEmulator(email: string): Promise<string> {
  const lookup = await fetch(
    `${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:lookup`,
    { method: 'POST', headers: OWNER, body: JSON.stringify({ email: [email] }) },
  );
  const { users } = (await lookup.json()) as { users?: Array<{ localId: string }> };
  const uid = users?.[0]?.localId;
  if (uid === undefined) throw new Error(`no emulator account for ${email}`);
  await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:update`, {
    method: 'POST',
    headers: OWNER,
    body: JSON.stringify({ localId: uid, emailVerified: true }),
  });
  return uid;
}

async function axeViolations(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async () => {
    // Runs in the page; the test tsconfig has no DOM types, hence the casts.
    const scope = globalThis as unknown as {
      axe: {
        run: (context: unknown, options: object) => Promise<{ violations: Array<{ id: string }> }>;
      };
      document: unknown;
    };
    const result = await scope.axe.run(scope.document, {
      runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'],
    });
    return result.violations.map((v) => v.id);
  });
}

const pathOf = (page: Page) => new URL(page.url()).pathname;

describe.each(Object.entries(VIEWPORTS))('journey 1 on %s', (name, viewport) => {
  let context: BrowserContext;
  let page: Page;
  let blocked: string[];

  beforeEach(async () => {
    await env.clearFirestore();
    await clearAuth();
    // A second company per person is part of this journey; the cap (1 since D-200, Premium
    // includes more) is tested in premium-companies.test.ts.
    await seedConfig(env, { config: { maxCompaniesPerUser: 5 } });
    context = await browser.newContext({ viewport });
    blocked = await guardNetwork(context);
    page = await context.newPage();
  });

  afterEach(async (testContext) => {
    if (testContext.task.result?.state === 'fail') {
      mkdirSync(`${REPO_ROOT}coverage/e2e`, { recursive: true });
      await page.screenshot({
        path: `${REPO_ROOT}coverage/e2e/${name}-${testContext.task.name.replace(/\W+/g, '-')}.png`,
        fullPage: true,
      });
    }
    await context.close();
  });

  it('sign up → verify → create company → land in the company → sign out', async () => {
    const email = `owner-${name}@example.com`;

    // Sign up; the unverified account is held at /check-email/.
    await page.goto(`${site.url}/signup/`);
    await page.getByLabel('Your name').fill('Sam Owner');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('checkbox', { name: 'I agree to the Terms and Privacy Policy' }).check();
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForURL((url) => url.pathname === '/check-email/');
    expect(await axeViolations(page)).toEqual([]);

    // The verified-email gate: onboarding sends an unverified user back.
    await page.goto(`${site.url}/onboarding/`);
    await page.waitForURL((url) => url.pathname === '/check-email/');
    await page.getByRole('button', { name: "I've verified my email" }).waitFor();

    // Verify in the emulator, then confirm in the app.
    const uid = await verifyInEmulator(email);
    await confirmVerified(page);
    await page.waitForURL((url) => url.pathname === '/onboarding/');

    // No companies yet: the create form.
    await page.getByRole('heading', { level: 1, name: 'Create your company' }).waitFor();
    expect(await axeViolations(page)).toEqual([]);
    await page.getByLabel('Company name').fill('  Maple   Hardware ');
    await page.getByRole('button', { name: 'Create company' }).click();
    await page.waitForURL(COMPANY_URL);
    // Home, the dashboard, is where a company opens (D-117).
    await page.getByRole('heading', { level: 1, name: 'Dashboard' }).waitFor();
    await page.getByText('Maple Hardware', { exact: true }).waitFor();
    expect(await axeViolations(page)).toEqual([]);

    // Server state: one company, created by this user, on the first (full) trial.
    const companyId = new URL(page.url()).searchParams.get('company') ?? '';
    const company = await adminRead(`companies/${companyId}`);
    expect(company).toMatchObject({ name: 'Maple Hardware', createdBy: uid, accessMode: 'full' });
    const sub = await adminRead(`companies/${companyId}/billing/subscription`);
    const days =
      ((sub?.['trialEndsAt'] as { toMillis(): number }).toMillis() -
        (sub?.['trialStartedAt'] as { toMillis(): number }).toMillis()) /
      (24 * 60 * 60 * 1000);
    expect([sub?.['status'], days]).toEqual(['trialing', seededConfig.trialDays]);
    expect(await adminList(`users/${uid}/memberships`)).toHaveLength(1);

    // With exactly one company, onboarding goes straight in.
    await page.goto(`${site.url}/onboarding/`);
    await page.waitForURL(COMPANY_URL);

    // Sign out, from the account menu (D-105); company pages then require sign-in again.
    await page.getByRole('button', { name: /^Account: / }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await page.waitForURL((url) => url.pathname === '/login/');
    await page.goto(`${site.url}/c/dashboard/?company=${companyId}`);
    await page.waitForURL((url) => url.pathname === '/login/');
    expect(pathOf(page)).toBe('/login/');

    expect(blocked).toEqual([]);
  });

  it('a lost createCompany response and a reload never create a second company', async () => {
    const email = `retry-${name}@example.com`;
    await page.goto(`${site.url}/signup/`);
    await page.getByLabel('Your name').fill('Sam Owner');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('checkbox', { name: 'I agree to the Terms and Privacy Policy' }).check();
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForURL((url) => url.pathname === '/check-email/');
    const uid = await verifyInEmulator(email);
    await confirmVerified(page);
    await page.waitForURL((url) => url.pathname === '/onboarding/');

    // First company, through the UI.
    await page.getByLabel('Company name').fill('Maple Hardware');
    await page.getByRole('button', { name: 'Create company' }).click();
    await page.waitForURL(COMPANY_URL);

    // A second one from the switcher; the server runs, but the browser never sees the answer.
    const requestIds: string[] = [];
    let drop = true;
    await page.route('**/createCompany', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue();
        return;
      }
      const body = JSON.parse(route.request().postData() ?? '{}') as {
        data?: { requestId?: string };
      };
      requestIds.push(body.data?.requestId ?? '');
      if (!drop) {
        await route.continue();
        return;
      }
      drop = false;
      await route.fetch();
      await route.abort('failed');
    });
    await page.goto(`${site.url}/companies/`);
    await page.getByRole('button', { name: 'Create another company' }).click();
    await page.getByLabel('Company name').fill('Lakeside Cafe');
    await page.getByRole('button', { name: 'Create company' }).click();
    await page.locator('main').getByRole('alert').waitFor();

    // Reload and try again with the same name: the same requestId, the same company.
    await page.reload();
    await page.getByRole('button', { name: 'Create another company' }).click();
    await page.getByLabel('Company name').fill('Lakeside Cafe');
    await page.getByRole('button', { name: 'Create company' }).click();
    await page.waitForURL(COMPANY_URL);

    expect(requestIds).toHaveLength(2);
    expect(requestIds[1]).toBe(requestIds[0]);
    const mirrors = await adminList(`users/${uid}/memberships`);
    expect(mirrors.map((m) => String(m.data['companyName'])).sort()).toEqual([
      'Lakeside Cafe',
      'Maple Hardware',
    ]);
    expect(blocked).toEqual([]);
  });
});
