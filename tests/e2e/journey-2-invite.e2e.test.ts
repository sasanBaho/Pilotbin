import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, type DocumentData } from 'firebase/firestore';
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
  agreedUser,
  axeViolations,
  COMPANY_URL,
  managerWithCompany,
  openSection,
  pageWidths,
  PASSWORD,
  reviewShot,
  signUpAndVerify,
  staleAuthTimeOnce,
  verifyInEmulator,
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
    await openSection(manager, 'Members');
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

    // The employee view: Items only; Members is for managers (D-096).
    const nav = employee.getByRole('navigation', { name: 'Company' });
    await nav.getByRole('link', { name: 'Items' }).waitFor();
    expect(await nav.getByRole('link').allInnerTexts()).toEqual(
      name === 'phone' ? ['Home', 'Items', 'Scan'] : ['Home', 'Items', 'Scan', 'Restock'],
    );
    // No Settings link; opening the page anyway shows the notice and no form.
    await employee.goto(`${site.url}/c/settings/?company=${companyId}`);
    await employee.getByText('Only managers can change company settings.').waitFor();
    expect(await employee.getByLabel('Company name').count()).toBe(0);
    expect(await axeViolations(employee)).toEqual([]);
    // The members address typed in: the notice, no team (journey 6 covers it in depth).
    await employee.goto(`${site.url}/c/members/?company=${companyId}`);
    await employee.getByText('Only managers can manage members.').waitFor();
    expect(await employee.locator('main').innerText()).not.toMatch(/Morgan|@example\.com/);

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
    await reauth.getByLabel('Password', { exact: true }).fill(PASSWORD);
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
    await agreedUser(otherEmail, 'Olive Other');
    const other = await newPage();
    await other.goto(link);
    await other.getByRole('link', { name: 'Sign in' }).click();
    await other.getByLabel('Email').fill(otherEmail);
    await other.getByLabel('Password', { exact: true }).fill(PASSWORD);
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

  // The owner's report: the verification email went to spam, and the person opened it in
  // another browser. The pending invite lives only in the first tab (D-068), so the other
  // browser has none and lands on Create company. The fix is messaging only.
  it('verifying in another browser: Create company says to open the invite link again; the link still works', async () => {
    const manager = await newPage();
    const { companyId } = await managerWithCompany(
      manager,
      site.url,
      `manager3-${name}@example.com`,
      'Harbour Signs',
    );
    const invitedEmail = `spam-${name}@example.com`;
    await manager.goto(`${site.url}/c/members/?company=${companyId}`);
    await manager.getByLabel('Email').fill(invitedEmail);
    await manager.getByRole('button', { name: 'Create invite link' }).click();
    const link = await manager.getByLabel('Invite link').inputValue();

    // The first browser: the invite, then sign up; the check-email page says what to expect.
    const first = await newPage();
    await first.goto(link);
    await first.getByRole('link', { name: 'Create account' }).click();
    await first.waitForURL((url) => url.pathname === '/signup/');
    await first.getByLabel('Your name').fill('Sam Spam');
    await first.getByLabel('Email').fill(invitedEmail);
    await first.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await first.getByRole('checkbox', { name: 'I agree to the Terms and Privacy Policy' }).check();
    await first.getByRole('button', { name: 'Create account' }).click();
    await first.waitForURL((url) => url.pathname === '/check-email/');
    const main = first.locator('main');
    await main.getByText('Keep this tab open.', { exact: false }).waitFor();
    expect(await main.innerText()).toContain(
      "After you verify, you'll join automatically; if verifying elsewhere, open the invite link again.",
    );
    await main.getByText("Can't find the email? Check your spam folder.").waitFor();
    await main.getByRole('button', { name: 'Send again' }).click();
    await main.getByText(/^You can send another email in \d+ s\.$/).waitFor();
    expect(await main.getByRole('button', { name: 'Send again' }).isDisabled()).toBe(true);
    expect(await axeViolations(first)).toEqual([]);
    await reviewShot(first, `check-email-invite-${name}`);

    // The first tab's status announcements, recorded as they happen (D-108): the page may
    // notice the verification and move on while the other browser is still signing in. The
    // move is a client-side navigation, so the recorder stays.
    await first.evaluate(() => {
      const scope = globalThis as unknown as {
        document: { querySelectorAll: (selector: string) => Iterable<{ textContent: string }> };
        MutationObserver: new (callback: () => void) => {
          observe: (target: unknown, options: Record<string, boolean>) => void;
        };
        statusLog: string[];
      };
      scope.statusLog = [];
      new scope.MutationObserver(() => {
        for (const el of scope.document.querySelectorAll('[role="status"]')) {
          if (el.textContent !== '' && !scope.statusLog.includes(el.textContent)) {
            scope.statusLog.push(el.textContent);
          }
        }
      }).observe(scope.document, { subtree: true, childList: true, characterData: true });
    });

    // Verified from the email, opened in another browser: sign in there.
    await verifyInEmulator(invitedEmail);
    const other = await newPage();
    await other.goto(`${site.url}/login/`);
    await other.getByLabel('Email').fill(invitedEmail);
    await other.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await other.getByRole('button', { name: 'Sign in' }).click();
    await other.waitForURL((url) => url.pathname === '/onboarding/');
    await other.getByRole('heading', { level: 1, name: 'Create your company' }).waitFor();
    await other.getByText('Joining an existing company? Open your invite link again.').waitFor();
    expect(await axeViolations(other)).toEqual([]);
    await reviewShot(other, `create-company-invite-hint-${name}`);

    // Opening the link again there joins.
    await other.goto(link);
    await other.getByRole('button', { name: 'Accept invitation' }).click();
    await other.getByRole('heading', { name: "You've joined Harbour Signs" }).waitFor();

    // The original tab notices the verification by itself (D-108): within 10 s, or at once when
    // it comes back to the front; it announces it and moves on to the invite (joined already,
    // it says so instead of joining twice). No tap on "I've verified my email".
    await first.bringToFront();
    await first.waitForURL((url) => url.pathname === '/invite/', { timeout: 20_000 });
    expect(
      await first.evaluate(() => (globalThis as unknown as { statusLog: string[] }).statusLog),
    ).toContain('Your email is verified. Taking you to your invitation…');

    for (const list of blocked) expect(list).toEqual([]);
  }, 180_000);
});

/**
 * Copy link without the Clipboard API (D-103), as on the dev server over a LAN address (http):
 * the page loses `navigator.clipboard` before any script runs. Chrome's copy command must still
 * copy; with that blocked too, the wording fits the device. 390 px (touch) and 1280 px, light and
 * dark, for the owner's review.
 */
describe('journey 2 (invite): Copy link without the Clipboard API (D-103)', () => {
  const contexts: BrowserContext[] = [];
  let blocked: string[][] = [];

  beforeEach(async () => {
    await env.clearFirestore();
    await clearAuth();
    await seedConfig(env);
    blocked = [];
  });

  afterEach(async () => {
    for (const context of contexts.splice(0)) await context.close();
  });

  async function contextFor(phone: boolean, colorScheme: 'light' | 'dark') {
    const context = await browser.newContext({
      viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 },
      hasTouch: phone,
      isMobile: phone,
      colorScheme,
    });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: site.url });
    blocked.push(await guardNetwork(context));
    contexts.push(context);
    return context;
  }

  /** No Clipboard API (an insecure context), no share sheet; optionally no copy command either. */
  const insecure = (page: Page, copyCommandWorks: boolean) =>
    page.addInitScript((works: boolean) => {
      const scope = globalThis as unknown as {
        navigator: object;
        document: { execCommand: (command: string) => boolean };
      };
      Object.defineProperty(scope.navigator, 'clipboard', { value: undefined });
      Object.defineProperty(scope.navigator, 'share', { value: undefined });
      if (!works) scope.document.execCommand = () => false;
    }, copyCommandWorks);

  it('the copy command copies the link; failing that, the device wording', async () => {
    const setUp = await contextFor(false, 'light');
    const managerPage = await setUp.newPage();
    const { companyId } = await managerWithCompany(
      managerPage,
      site.url,
      'manager-copy@example.com',
      'Copy Test Co.',
    );
    const membersUrl = `${site.url}/c/members/?company=${companyId}`;
    const invite = async (page: Page, email: string) => {
      await page.goto(membersUrl);
      await page.getByLabel('Email').fill(email);
      await page.getByRole('button', { name: 'Create invite link' }).click();
      return page.getByLabel('Invite link').inputValue();
    };

    // The copy command, really copying: read back from a page that has the Clipboard API.
    const lan = await setUp.newPage();
    await insecure(lan, true);
    const link = await invite(lan, 'copied@example.com');
    const copyButton = lan.getByRole('button', { name: 'Copy link' });
    await copyButton.click();
    expect(await lan.getByRole('status').filter({ hasText: 'Link copied.' }).count()).toBe(1);
    expect(
      await copyButton.evaluate(
        (el) =>
          el ===
          (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument
            .activeElement,
      ),
    ).toBe(true);
    expect(
      await managerPage.evaluate(() =>
        (
          globalThis as unknown as {
            navigator: { clipboard: { readText: () => Promise<string> } };
          }
        ).navigator.clipboard.readText(),
      ),
    ).toBe(link);

    // Nothing can copy: the field is selected, and the wording fits the device.
    for (const [phone, scheme, wording] of [
      [true, 'light', 'Touch and hold the link, then tap Copy.'],
      [true, 'dark', 'Touch and hold the link, then tap Copy.'],
      [false, 'light', 'Press Ctrl+C or ⌘C to copy the selected link.'],
      [false, 'dark', 'Press Ctrl+C or ⌘C to copy the selected link.'],
    ] as const) {
      const context = await contextFor(phone, scheme);
      const page = await context.newPage();
      await insecure(page, false);
      await page.goto(`${site.url}/login/`);
      await page.getByLabel('Email').fill('manager-copy@example.com');
      await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.waitForURL(COMPANY_URL);
      await invite(page, `manual-${String(phone)}-${scheme}@example.com`);
      if (phone) await page.getByRole('button', { name: 'Copy link' }).tap();
      else await page.getByRole('button', { name: 'Copy link' }).click();
      await page.getByRole('status').filter({ hasText: wording }).waitFor();
      const field = page.getByLabel('Invite link');
      expect(
        await field.evaluate((el) => {
          const input = el as unknown as {
            value: string;
            selectionStart: number;
            selectionEnd: number;
            ownerDocument: { activeElement: unknown };
          };
          return [
            input.ownerDocument.activeElement === el,
            input.selectionStart,
            input.selectionEnd === input.value.length,
          ];
        }),
      ).toEqual([true, 0, true]);
      const [scrollWidth, clientWidth] = await pageWidths(page);
      expect(scrollWidth).toBe(clientWidth);
      expect(await axeViolations(page)).toEqual([]);
      await reviewShot(page, `copy-link-manual-${phone ? '390' : '1280'}-${scheme}`);
    }
    for (const list of blocked) expect(list).toEqual([]);
  }, 240_000);
});
