import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, type DocumentData } from 'firebase/firestore';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asAdmin } from '../support/actors';
import { clearAuth, createUser, markEmailVerified } from '../support/auth-emulator';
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
  managerWithCompany,
  PASSWORD,
  signUpAndVerify,
  staleAuthTimeOnce,
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 2, invite part (TEST_STRATEGY §9, D-068): a manager invites, the link is shown
 * once, a signed-out person opens it, signs up, verifies and comes back to the invite without
 * losing it, accepts, and sees the employee view; the manager promotes them through the
 * re-authentication dialog, then removes them. Plus every invite failure screen. Real browser,
 * real static export, test emulators only; no sleeps.
 */
const INVALID_TITLE = "This invite link can't be used";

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

describe.each(Object.entries(VIEWPORTS))('journey 2 (invite) on %s', (name, viewport) => {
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

  it('invite → open signed out → sign up → back to the invite → accept → promote (re-auth) → remove', async () => {
    const manager = await newPage();
    const { companyId } = await managerWithCompany(
      manager,
      site.url,
      `manager-${name}@example.com`,
      'Maple Hardware',
    );
    const employeeEmail = `employee-${name}@example.com`;

    // Members, through the company navigation.
    await manager
      .getByRole('navigation', { name: 'Company' })
      .getByRole('link', { name: 'Members' })
      .click();
    await manager.getByRole('heading', { level: 1, name: 'Members' }).waitFor();
    expect(await axeViolations(manager)).toEqual([]);

    // Create the invite: the link is shown once.
    await manager.getByLabel('Email').fill(employeeEmail);
    await manager.getByRole('button', { name: 'Create invite link' }).click();
    await manager.getByRole('heading', { name: `Invite link for ${employeeEmail}` }).waitFor();
    const link = await manager.getByLabel('Invite link').inputValue();
    expect(link.startsWith(`${site.url}/invite/#c=${companyId}&i=`)).toBe(true);
    await manager.getByRole('button', { name: 'Copy link' }).click();
    await manager.getByText('Link copied.').waitFor();
    expect(
      await manager.evaluate(() =>
        (
          globalThis as unknown as {
            navigator: { clipboard: { readText: () => Promise<string> } };
          }
        ).navigator.clipboard.readText(),
      ),
    ).toBe(link);
    expect(await axeViolations(manager)).toEqual([]);
    const token = new URLSearchParams(new URL(link).hash.slice(1)).get('t') ?? '';
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await manager.getByRole('button', { name: 'Done' }).click();
    await manager.reload();
    await manager.getByRole('heading', { name: 'Pending invites' }).waitFor();
    expect(await manager.getByLabel('Invite link').count()).toBe(0);
    expect(await manager.content()).not.toContain(token);
    // The token is nowhere in this browser's storage.
    expect(
      await manager.evaluate(() => {
        interface Store {
          length: number;
          key: (i: number) => string | null;
          getItem: (key: string) => string | null;
        }
        const scope = globalThis as unknown as { localStorage: Store; sessionStorage: Store };
        const dump = (store: Store) =>
          Array.from({ length: store.length }, (_, i) => store.getItem(store.key(i) ?? ''));
        return JSON.stringify([dump(scope.localStorage), dump(scope.sessionStorage)]);
      }),
    ).not.toContain(token);

    // A second browser, signed out, opens the link: the fragment leaves the address bar.
    const employee = await newPage();
    await employee.goto(link);
    await employee.getByRole('heading', { name: "You've been invited to Pilotbin" }).waitFor();
    expect(employee.url()).toBe(`${site.url}/invite/`);
    expect(await axeViolations(employee)).toEqual([]);
    await employee.getByRole('link', { name: 'Create account' }).click();
    await employee.waitForURL((url) => url.pathname === '/signup/');
    await employee.getByText("You're joining from an invite.", { exact: false }).waitFor();
    const employeeUid = await signUpAndVerify(employee, 'Erin Employee', employeeEmail);

    // Back on the invite, explicitly.
    await employee.waitForURL((url) => url.pathname === '/invite/');
    await employee.getByRole('heading', { name: 'Join a company' }).waitFor();
    await employee.getByText(employeeEmail).waitFor();
    expect(await axeViolations(employee)).toEqual([]);
    await employee.getByRole('button', { name: 'Accept invitation' }).click();
    await employee.getByRole('heading', { name: "You've joined Maple Hardware" }).waitFor();
    expect(await axeViolations(employee)).toEqual([]);
    expect(
      await employee.evaluate(() => sessionStorage.getItem('pilotbin.pendingInvite')),
    ).toBeNull();
    await employee.getByRole('link', { name: 'Open Maple Hardware' }).click();
    await employee.waitForURL(COMPANY_URL);

    // The employee view: names and roles, Leave, nothing for managers.
    const nav = employee.getByRole('navigation', { name: 'Company' });
    await nav.getByRole('link', { name: 'Members' }).waitFor();
    expect(await nav.getByRole('link').allInnerTexts()).toEqual(['Dashboard', 'Members']);
    // No Settings link; opening the page anyway shows the notice and no form.
    await employee.goto(`${site.url}/c/settings/?company=${companyId}`);
    await employee.getByText('Only managers can change company settings.').waitFor();
    expect(await employee.getByLabel('Company name').count()).toBe(0);
    expect(await axeViolations(employee)).toEqual([]);
    await nav.getByRole('link', { name: 'Members' }).click();
    await employee.getByRole('heading', { level: 1, name: 'Members' }).waitFor();
    await employee.getByText('Morgan Manager').waitFor();
    const main = employee.locator('main');
    expect(await main.getByRole('heading', { name: 'Invite someone' }).count()).toBe(0);
    expect(await main.innerText()).not.toMatch(/@example\.com/);
    expect(await main.getByRole('button', { name: /Make|Remove/ }).count()).toBe(0);
    expect(await main.getByRole('button', { name: 'Leave company' }).count()).toBe(1);
    expect(await axeViolations(employee)).toEqual([]);

    // The manager promotes the employee; the server wants a recent sign-in.
    const stale = await staleAuthTimeOnce(manager, 'updateMemberRole', 10);
    await manager.reload();
    const row = manager.locator('li', { hasText: 'Erin Employee' });
    await row.getByRole('button', { name: 'Make manager' }).click();
    await manager
      .getByRole('dialog', { name: 'Make Erin Employee a manager?' })
      .getByRole('button', { name: 'Make manager' })
      .click();
    const reauth = manager.getByRole('dialog', { name: "Confirm it's you" });
    await reauth.waitFor();
    expect(await axeViolations(manager)).toEqual([]);
    await reauth.getByLabel('Password').fill(PASSWORD);
    await reauth.getByRole('button', { name: 'Confirm' }).click();
    await manager.getByText('Erin Employee is now a manager.').waitFor();
    expect([stale.rewritten(), stale.calls()]).toEqual([1, 2]);
    expect((await adminRead(`companies/${companyId}/members/${employeeUid}`))?.['role']).toBe(
      'manager',
    );

    // Removal: confirmed, immediate for the removed person.
    await row.getByRole('button', { name: 'Remove' }).click();
    await manager
      .getByRole('dialog', { name: 'Remove Erin Employee?' })
      .getByRole('button', { name: 'Remove' })
      .click();
    await manager.getByText('Erin Employee was removed.').waitFor();
    await employee.getByRole('heading', { name: "You don't have access to this page" }).waitFor();

    for (const list of blocked) expect(list).toEqual([]);
  }, 180_000);

  it('failure screens: wrong account, tampered, revoked and malformed links, and "Not now"', async () => {
    const manager = await newPage();
    const { companyId } = await managerWithCompany(
      manager,
      site.url,
      `manager2-${name}@example.com`,
      'Lakeside Cafe',
    );
    const invitedEmail = `invited-${name}@example.com`;
    await manager.goto(`${site.url}/c/members/?company=${companyId}`);
    await manager.getByLabel('Email').fill(invitedEmail);
    await manager.getByRole('button', { name: 'Create invite link' }).click();
    const link = await manager.getByLabel('Invite link').inputValue();
    await manager.getByRole('button', { name: 'Copy link' }).click();
    await manager.getByRole('button', { name: 'Done' }).click();

    // Someone else, signed in with a different verified account.
    const otherEmail = `other-${name}@example.com`;
    await markEmailVerified(await createUser(otherEmail, 'Olive Other'));
    const other = await newPage();
    await other.goto(link);
    await other.getByRole('link', { name: 'Sign in' }).click();
    await other.getByLabel('Email').fill(otherEmail);
    await other.getByLabel('Password').fill(PASSWORD);
    await other.getByRole('button', { name: 'Sign in' }).click();
    await other.waitForURL((url) => url.pathname === '/invite/');
    await other.getByRole('button', { name: 'Accept invitation' }).click();
    await other
      .getByRole('heading', { name: 'This invite is for a different email address' })
      .waitFor();
    const mismatch = await other.locator('main').innerText();
    expect(mismatch).toContain(otherEmail);
    expect(mismatch).not.toContain(invitedEmail);
    expect(await axeViolations(other)).toEqual([]);
    await other.getByRole('button', { name: 'Not now' }).click();
    await other.waitForURL((url) => url.pathname === '/onboarding/');

    // A tampered token: the same single wording.
    const hash = new URL(link).hash;
    const token = new URLSearchParams(hash.slice(1)).get('t') ?? '';
    const tampered = link.replace(token, `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`);
    await other.goto(tampered);
    await other.getByRole('button', { name: 'Accept invitation' }).click();
    await other.getByRole('heading', { name: INVALID_TITLE }).waitFor();
    const tamperedText = await other.locator('main').innerText();
    expect(await axeViolations(other)).toEqual([]);

    // A malformed link never reaches the server and reads the same.
    await other.goto(`${site.url}/invite/#c=${companyId}&i=short&t=x`);
    await other.getByRole('heading', { name: INVALID_TITLE }).waitFor();
    expect(other.url()).toBe(`${site.url}/invite/`);
    expect(await other.locator('main').innerText()).toBe(tamperedText);

    // Revoked: the invited person gets the same wording.
    const pending = manager.locator('li', { hasText: invitedEmail });
    await pending.getByRole('button', { name: 'Revoke' }).click();
    await manager
      .getByRole('dialog', { name: `Revoke the invite for ${invitedEmail}?` })
      .getByRole('button', { name: 'Revoke invite' })
      .click();
    await manager.getByText('Invite revoked.').waitFor();
    const invited = await newPage();
    await invited.goto(link);
    await invited.getByRole('link', { name: 'Create account' }).click();
    await signUpAndVerify(invited, 'Ivy Invited', invitedEmail);
    await invited.waitForURL((url) => url.pathname === '/invite/');
    await invited.getByRole('button', { name: 'Accept invitation' }).click();
    await invited.getByRole('heading', { name: INVALID_TITLE }).waitFor();
    expect(await invited.locator('main').innerText()).toBe(tamperedText);

    for (const list of blocked) expect(list).toEqual([]);
  }, 180_000);
});
