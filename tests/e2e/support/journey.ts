import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

import { TERMS_VERSION } from '@pilotbin/shared';
import type { Locator, Page, Route } from 'playwright-core';

import { createUser, markEmailVerified, type TestUser } from '../../support/auth-emulator';
import { call } from '../../support/callables';
import { emulators, PROJECT_ID, readRepoFile, REPO_ROOT } from '../../support/emulators';

/** Shared steps for the E2E journeys (emulators only, D-045). */

// axe-core is the web app's (D-038); reuse that copy rather than adding a dependency here.
const AXE = readRepoFile(
  createRequire(`${REPO_ROOT}apps/web/package.json`)
    .resolve('axe-core/axe.min.js')
    .slice(REPO_ROOT.length),
);
const AUTH = `http://${emulators.auth.host}:${String(emulators.auth.port)}`;
const OWNER = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };
export const PASSWORD = 'correct-horse-battery';
/** Where a company opens, for every role: Home, the dashboard (D-117). */
export const COMPANY_URL = /\/c\/dashboard\/\?company=[0-9a-f]{32}$/;

/**
 * Waits for every running CSS transition and finite animation to finish. Buttons animate their colours,
 * so a check right after a theme switch, or after a busy button comes back, would measure colours
 * halfway (an axe colour-contrast failure that isn't real, journey 12).
 */
export async function settleAnimations(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const scope = globalThis as unknown as {
      document: {
        getAnimations: () => Array<{
          finished: Promise<unknown>;
          effect: { getComputedTiming: () => { endTime?: number | string } } | null;
        }>;
      };
    };
    // Only animations that end: a spinner repeats forever, and its `finished` never comes.
    const ending = scope.document
      .getAnimations()
      .filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming().endTime)));
    await Promise.all(ending.map((a) => a.finished.catch(() => undefined)));
  });
}

export async function axeViolations(page: Page): Promise<string[]> {
  await settleAnimations(page);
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

/**
 * A verified account made through the emulator's API that has agreed to the Terms in force, as
 * one signed up through the form has (D-171); without it the app shows the accept screen first.
 */
export async function agreedUser(email: string, displayName?: string): Promise<TestUser> {
  const user = await markEmailVerified(await createUser(email, displayName));
  const res = await call('ensureProfile', { acceptTermsVersion: TERMS_VERSION }, user.idToken);
  if (res.status !== 200) throw new Error(`ensureProfile refused: ${JSON.stringify(res.body)}`);
  return user;
}

/** Marks the account verified through the Auth emulator's admin API; no email is sent anywhere. */
export async function verifyInEmulator(email: string): Promise<string> {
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

/** From /signup/ (already open) to /check-email/, then verified, ending where the app sends it. */
export async function signUpAndVerify(page: Page, name: string, email: string): Promise<string> {
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('checkbox', { name: 'I agree to the Terms and Privacy Policy' }).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForURL((url) => url.pathname === '/check-email/');
  const uid = await verifyInEmulator(email);
  await confirmVerified(page);
  return uid;
}

/**
 * Taps "I've verified my email" on /check-email/. Since D-108 the page also notices the
 * verification by itself (every 10 s, and on focus), so it may move on first: that's fine.
 */
export async function confirmVerified(page: Page): Promise<void> {
  try {
    await page.getByRole('button', { name: "I've verified my email" }).click({ timeout: 15_000 });
  } catch (error) {
    await page
      .waitForURL((url) => url.pathname !== '/check-email/', { timeout: 5_000 })
      .catch(() => {
        throw error;
      });
  }
}

/** A new verified manager with one company, through the UI; returns the company ID. */
export async function managerWithCompany(
  page: Page,
  siteUrl: string,
  email: string,
  company: string,
): Promise<{ uid: string; companyId: string }> {
  await page.goto(`${siteUrl}/signup/`);
  const uid = await signUpAndVerify(page, 'Morgan Manager', email);
  await page.waitForURL((url) => url.pathname === '/onboarding/');
  await page.getByLabel('Company name').fill(company);
  await page.getByRole('button', { name: 'Create company' }).click();
  await page.waitForURL(COMPANY_URL);
  return { uid, companyId: new URL(page.url()).searchParams.get('company') ?? '' };
}

/**
 * Rewrites the ID token of the next POST to `callable` so its auth_time is `minutesAgo` minutes
 * old (D-064), then lets every later request through untouched. Only requests to the local
 * Functions emulator are touched; the emulator decodes tokens without verifying signatures
 * (D-044), so this works there and nowhere else (D-068 decision 10).
 */
export async function staleAuthTimeOnce(
  page: Page,
  callable: string,
  minutesAgo: number,
): Promise<{ rewritten: () => number; calls: () => number }> {
  let rewritten = 0;
  let calls = 0;
  const pattern = `http://127.0.0.1:${String(emulators.functions.port)}/**/${callable}`;
  await page.route(pattern, async (route: Route) => {
    const request = route.request();
    if (request.method() !== 'POST') {
      await route.continue();
      return;
    }
    calls += 1;
    const header = request.headers()['authorization'] ?? '';
    if (rewritten > 0 || !header.startsWith('Bearer ')) {
      await route.continue();
      return;
    }
    const [head, payload, signature] = header.slice('Bearer '.length).split('.');
    const claims = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString('utf8')) as object;
    const stale = Buffer.from(
      JSON.stringify({ ...claims, auth_time: Math.floor(Date.now() / 1000) - minutesAgo * 60 }),
      'utf8',
    ).toString('base64url');
    rewritten += 1;
    await route.continue({
      headers: {
        ...request.headers(),
        authorization: `Bearer ${[head, stale, signature ?? ''].join('.')}`,
      },
    });
  });
  return { rewritten: () => rewritten, calls: () => calls };
}

/** Signs an existing verified account in from /login/; with one company it lands in it. */
export async function signIn(page: Page, siteUrl: string, email: string): Promise<void> {
  await page.goto(`${siteUrl}/login/`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(COMPANY_URL);
}

/**
 * From the manager's members page: invites `email` as an employee, and has `invitee` (a fresh,
 * signed-out page) sign up through the link and accept. Returns the new member's uid.
 */
export async function inviteAndAccept(
  manager: Page,
  invitee: Page,
  email: string,
  name: string,
): Promise<string> {
  await manager.getByLabel('Email').fill(email);
  await manager.getByRole('button', { name: 'Create invite link' }).click();
  const link = await manager.getByLabel('Invite link').inputValue();
  await manager.getByRole('button', { name: 'Copy link' }).click();
  await manager.getByRole('button', { name: 'Done' }).click();
  await invitee.goto(link);
  await invitee.getByRole('link', { name: 'Create account' }).click();
  await invitee.waitForURL((url) => url.pathname === '/signup/');
  const uid = await signUpAndVerify(invitee, name, email);
  await invitee.waitForURL((url) => url.pathname === '/invite/');
  await invitee.getByRole('button', { name: 'Accept invitation' }).click();
  await invitee.getByRole('heading', { name: /^You've joined / }).waitFor();
  return uid;
}

/** [scrollWidth, clientWidth] of the page; equal when nothing scrolls sideways (D-068 §7). */
export async function pageWidths(page: Page): Promise<[number, number]> {
  return page.evaluate(() => {
    const root = (
      globalThis as unknown as {
        document: { documentElement: { scrollWidth: number; clientWidth: number } };
      }
    ).document.documentElement;
    return [root.scrollWidth, root.clientWidth] as [number, number];
  });
}

/**
 * Saves a screenshot of a screen the owner reviews (UI slices), only when E2E_SHOTS is set:
 * `E2E_SHOTS=1 pnpm -w test:e2e` writes them to coverage/e2e/shots/ (git-ignored).
 */
export async function reviewShot(page: Page, label: string): Promise<void> {
  if (process.env['E2E_SHOTS'] === undefined) return;
  await settleAnimations(page);
  mkdirSync(`${REPO_ROOT}coverage/e2e/shots`, { recursive: true });
  await page.screenshot({ path: `${REPO_ROOT}coverage/e2e/shots/${label}.png`, fullPage: true });
}

/**
 * Opens a company section from the navigation (D-117): inline on desktop; on phones a manager's
 * Members and Settings sit in More, so it opens More first when the link isn't shown.
 */
export async function openSection(page: Page, name: string): Promise<void> {
  const nav = page.getByRole('navigation', { name: 'Company' });
  // Home is shown at every width: once it is, the rest of the bar is too.
  await nav.getByRole('link', { name: 'Home', exact: true }).waitFor();
  const link = nav.getByRole('link', { name, exact: true });
  if (await link.isVisible()) {
    await link.click();
    return;
  }
  await nav.getByRole('button', { name: /^More/ }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

/**
 * Opens a Settings section from its own menu (one section at a time since 2026-11-16): a pill
 * row on a phone, a column on desktop. The link's name may end in ", unsaved changes".
 */
export async function openSettingsTab(page: Page, label: string): Promise<void> {
  const name = new RegExp(`^${label}(, unsaved changes)?$`);
  const link = page
    .getByRole('navigation', { name: 'Settings sections' })
    .getByRole('link', { name });
  await link.click();
  await page
    .locator('nav[aria-label="Settings sections"] a[aria-current="page"]', { hasText: name })
    .waitFor();
}

/**
 * Opens a company page from the navigation: its link, or below 1024 px from More when the phone
 * bar keeps it there (Catalog, Members, Settings; D-179 §9 moved Catalog into More).
 */
export async function openFromNav(page: Page, label: string): Promise<void> {
  const nav = page.getByRole('navigation', { name: 'Company' });
  if ((page.viewportSize()?.width ?? 1280) >= 1024) {
    await nav.getByRole('link', { name: label, exact: true }).click();
    return;
  }
  const link = nav.getByRole('link', { name: label, exact: true });
  await nav.getByRole('link', { name: 'Home', exact: true }).waitFor();
  if (await link.isVisible()) {
    await link.click();
    return;
  }
  await nav.getByRole('button', { name: /^More/ }).click();
  await page
    .getByRole('menu', { name: /^More/ })
    .getByRole('menuitem', { name: label, exact: true })
    .click();
}

const wide = (page: Page) => (page.viewportSize()?.width ?? 1280) >= 1024;

/**
 * Where the Items page's Show, Filter by and Sort by are (D-184): the page from 1024 px; below,
 * the Filters sheet, opened here if it isn't open yet. Query the controls inside what it returns.
 */
export async function itemFilters(page: Page): Promise<Locator> {
  if (wide(page)) return page.getByRole('main');
  const sheet = page.getByRole('dialog', { name: 'Filters' });
  if (!(await sheet.isVisible())) await page.getByRole('button', { name: /^Filters/ }).click();
  await sheet.waitFor();
  return sheet;
}

/** Closes the Filters sheet (phones) if it is open; nothing from 1024 px. */
export async function closeItemFilters(page: Page): Promise<void> {
  const sheet = page.getByRole('dialog', { name: 'Filters' });
  if (!wide(page) && (await sheet.isVisible())) {
    await sheet.getByRole('button', { name: 'Done' }).click();
    await sheet.waitFor({ state: 'hidden' });
  }
}

/**
 * Opens an item tool from the Items page (D-184): its button in the header from 1024 px (Export
 * a button, the others links), or the gear "Item tools" menu on phones.
 */
export async function openItemTool(page: Page, label: string): Promise<void> {
  if (wide(page)) {
    const main = page.getByRole('main');
    await main
      .getByRole(label === 'Export' ? 'button' : 'link', { name: label, exact: true })
      .click();
    return;
  }
  await page.getByRole('button', { name: 'Item tools' }).click();
  await page
    .getByRole('menu', { name: 'Item tools' })
    .getByRole('menuitem', { name: label, exact: true })
    .click();
}
