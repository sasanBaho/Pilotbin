import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { TERMS_VERSION } from '@pilotbin/shared';
import { doc, getDoc, Timestamp, updateDoc, type DocumentData } from 'firebase/firestore';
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
import { guardNetwork, launchChrome, VIEWPORTS } from './support/browser';
import { agreedUser, axeViolations, PASSWORD, verifyInEmulator } from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 28 (D-171): agreeing to the Terms and Privacy Policy. Sign-up creates the account
 * only with the box ticked, and records the agreement; an account without one (a Google sign-in,
 * an invitee, an existing account) gets the accept screen before anything else, an invitee then
 * still joins; a new version asks again. Emulators and the static export only; no sleeps.
 */
let env: RulesTestEnvironment;
let site: { url: string; close: () => Promise<void> };
let browser: Browser;

const TERMS_BOX = 'I agree to the Terms and Privacy Policy';
const ACCEPT_TITLE = 'Before you continue';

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

async function profile(uid: string): Promise<DocumentData | undefined> {
  let data: DocumentData | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, `users/${uid}`))).data();
  });
  return data;
}

describe.each(Object.entries(VIEWPORTS))('journey 28 (Terms) on %s', (name, viewport) => {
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

  async function signIn(page: Page, email: string) {
    await page.goto(`${site.url}/login/`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
  }

  /** The accept screen, with both links to www.pilotbin.com in a new tab. */
  async function expectAcceptScreen(page: Page, message: RegExp) {
    await page.getByRole('heading', { level: 1, name: ACCEPT_TITLE }).waitFor();
    const main = page.locator('main');
    expect(await main.innerText()).toMatch(message);
    for (const [label, href] of [
      [/^Terms of service/, 'https://www.pilotbin.com/terms'],
      [/^Privacy Policy/, 'https://www.pilotbin.com/privacy'],
    ] as const) {
      const link = main.getByRole('link', { name: label });
      expect(await link.getAttribute('href')).toBe(href);
      expect(await link.getAttribute('target')).toBe('_blank');
    }
    expect(await axeViolations(page)).toEqual([]);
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

  it('sign-up needs the box ticked, records the agreement, and never shows the screen', async () => {
    const email = `ticked-${name}@example.com`;
    const page = await newPage();
    await page.goto(`${site.url}/signup/`);
    await page.getByLabel('Your name').fill('Tia Ticked');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByText('Tick the box to agree to the Terms and Privacy Policy.').waitFor();
    expect(new URL(page.url()).pathname).toBe('/signup/');
    // No account was created.
    await expect(verifyInEmulator(email)).rejects.toThrow(/no emulator account/);

    await page.getByRole('checkbox', { name: TERMS_BOX }).check();
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForURL((url) => url.pathname === '/check-email/');
    const uid = await verifyInEmulator(email);
    await page.getByRole('button', { name: "I've verified my email" }).click();
    await page.waitForURL((url) => url.pathname === '/onboarding/');
    await page.getByRole('heading', { level: 1, name: 'Create your company' }).waitFor();
    expect(await page.getByRole('heading', { name: ACCEPT_TITLE }).count()).toBe(0);

    const data = await profile(uid);
    expect(data?.['termsVersion']).toBe(TERMS_VERSION);
    expect(data?.['termsAcceptedAt']).toBeInstanceOf(Timestamp);
    expect(blocked.flat()).toEqual([]);
  });

  it('an account without an agreement (a Google sign-in) sees the screen before anything else', async () => {
    const email = `google-${name}@example.com`;
    const account = await markEmailVerified(await createUser(email, 'Gus Google'));
    const page = await newPage();
    await signIn(page, email);
    await page.waitForURL((url) => url.pathname === '/onboarding/');
    await expectAcceptScreen(page, /please read and agree to our Terms and Privacy Policy/);

    // Every page waits for it: the company list too.
    await page.goto(`${site.url}/companies/`);
    await page.getByRole('heading', { level: 1, name: ACCEPT_TITLE }).waitFor();
    expect(await page.getByLabel('Company name').count()).toBe(0);

    await page.getByRole('button', { name: 'I agree' }).click();
    await page.getByRole('heading', { level: 1, name: 'Create your company' }).waitFor();
    expect((await profile(account.uid))?.['termsVersion']).toBe(TERMS_VERSION);

    // Once only: a reload goes straight on.
    await page.reload();
    await page.getByRole('heading', { level: 1, name: 'Create your company' }).waitFor();
    expect(blocked.flat()).toEqual([]);
  });

  it('a new version asks again, saying the terms changed', async () => {
    const email = `bump-${name}@example.com`;
    const account = await agreedUser(email, 'Val Version');
    await asAdmin(env, async (db) => {
      await updateDoc(doc(db, `users/${account.uid}`), {
        termsVersion: '2020-01-01',
        termsAcceptedAt: Timestamp.fromMillis(1_000),
      });
    });
    const page = await newPage();
    await signIn(page, email);
    await expectAcceptScreen(page, /We've updated our Terms and Privacy Policy/);
    await page.getByRole('button', { name: 'I agree' }).click();
    await page.getByRole('heading', { level: 1, name: 'Create your company' }).waitFor();
    const data = await profile(account.uid);
    expect(data?.['termsVersion']).toBe(TERMS_VERSION);
    expect((data?.['termsAcceptedAt'] as Timestamp).toMillis()).toBeGreaterThan(1_000);
    expect(blocked.flat()).toEqual([]);
  });

  it('an invitee without an agreement agrees first, then still joins', async () => {
    const manager = await agreedUser(`manager-${name}@example.com`, 'Morgan Manager');
    const created = await call(
      'createCompany',
      { name: 'Harbor Print Co.', timezone: 'America/Toronto', requestId: crypto.randomUUID() },
      manager.idToken,
    );
    const { companyId } = created.body.result as { companyId: string };
    const inviteeEmail = `invitee-${name}@example.com`;
    const sent = await call(
      'inviteMember',
      { companyId, email: inviteeEmail, role: 'employee' },
      manager.idToken,
    );
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const { inviteId, token } = sent.body.result as { inviteId: string; token: string };
    await markEmailVerified(await createUser(inviteeEmail, 'Ida Invitee'));

    const page = await newPage();
    await page.goto(`${site.url}/invite/#c=${companyId}&i=${inviteId}&t=${token}`);
    await page.getByRole('heading', { name: "You've been invited to Pilotbin" }).waitFor();
    // The token left the address bar before anything else, as always (D-068).
    expect(page.url()).toBe(`${site.url}/invite/`);
    await page.getByRole('link', { name: 'Sign in' }).click();
    await page.getByLabel('Email').fill(inviteeEmail);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL((url) => url.pathname === '/invite/');
    await expectAcceptScreen(page, /please read and agree/);

    await page.getByRole('button', { name: 'I agree' }).click();
    await page.getByRole('heading', { name: 'Join a company' }).waitFor();
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await page.getByRole('heading', { name: "You've joined Harbor Print Co." }).waitFor();
    expect(blocked.flat()).toEqual([]);
  });
});
