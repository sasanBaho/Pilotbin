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
import { seedItems } from '../support/items';
import { guardNetwork, launchChrome } from './support/browser';
import {
  axeViolations,
  inviteAndAccept,
  managerWithCompany,
  pageWidths,
  reviewShot,
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 14: the polish slice (D-114), at 390 px (touch) and 1280 px, light and dark. A
 * focused text field has the neutral ring, never red; a field is red only once it is invalid
 * after a submit, with its words; Show password on sign-in (pressed, "Hide password", back to
 * masked on submit); the item page's header with one status, for a manager and an employee, and
 * "± Update" named "Update".
 */
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false },
} as const;
/** The neutral focus ring (globals.css `--color-focus-outer`, D-127), as Chrome reports it. */
const RING = { light: 'rgb(53, 60, 69)', dark: 'rgb(195, 200, 208)' } as const;
const LOW = 'lowInkAAAAAAAAAAAAA1';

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

describe.each(Object.entries(DEVICES))('journey 14 (polish, D-114) at %s', (name, device) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  let blocked: string[][] = [];
  const width = name === 'phone' ? '390' : '1280';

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
          path: `${REPO_ROOT}coverage/e2e/${name}-${testContext.task.name.replace(/\W+/g, '-')}-${String(i)}.png`,
          fullPage: true,
        });
      }
    }
    for (const context of contexts.splice(0)) await context.close();
    pages.length = 0;
  });

  /** No sideways scroll, no axe violation, and the review shots in light and dark. */
  async function checkAndShoot(page: Page, label: string, keepFocus?: () => Promise<void>) {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await keepFocus?.();
      const [scrollWidth, clientWidth] = await pageWidths(page);
      expect(scrollWidth, label).toBe(clientWidth);
      expect(await axeViolations(page), label).toEqual([]);
      await keepFocus?.();
      await reviewShot(page, `polish-${label}-${width}-${colorScheme}`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
  }

  it('focus is neutral; red only when invalid, with words; Show password', async () => {
    const page = await newPage();
    await page.goto(`${site.url}/login/`);
    const email = page.getByLabel('Email');
    const password = page.getByLabel('Password', { exact: true });
    const toggle = page.getByRole('button', { name: /^(Show|Hide) password$/ });

    // Focus: the neutral ring, in both themes; never red, and not invalid.
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await email.focus();
      const ring = await email.evaluate((el) => {
        const style = (
          globalThis as unknown as {
            getComputedStyle: (e: unknown) => { outlineColor: string; outlineStyle: string };
          }
        ).getComputedStyle(el);
        return [style.outlineStyle, style.outlineColor];
      });
      expect(ring).toEqual(['solid', RING[scheme]]);
    }
    await page.emulateMedia({ colorScheme: 'light' });
    await email.fill('morgan@example');
    expect(await email.getAttribute('aria-invalid')).toBeNull();
    await checkAndShoot(page, 'focus', () => email.focus());

    // Left untouched or half-typed, a field isn't red; after a submit attempt it is, with words.
    await password.focus();
    await email.focus();
    expect(await password.getAttribute('aria-invalid')).toBeNull();
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForFunction(() =>
      Boolean(
        (
          globalThis as unknown as { document: { querySelector: (s: string) => unknown } }
        ).document.querySelector('[aria-invalid="true"]'),
      ),
    );
    expect(await email.getAttribute('aria-invalid')).toBe('true');
    const describedBy = (await email.getAttribute('aria-describedby')) ?? '';
    expect(await page.locator(`[id="${describedBy}"]`).innerText()).not.toBe('');
    await checkAndShoot(page, 'invalid');

    // Show password: masked first; the toggle shows it, pressed; Sign in masks it again.
    await email.fill('morgan@example.com');
    await password.fill('not-the-password');
    expect(await password.getAttribute('type')).toBe('password');
    expect(await password.getAttribute('autocomplete')).toBe('current-password');
    expect(await toggle.getAttribute('aria-pressed')).toBe('false');
    expect(await toggle.getAttribute('aria-label')).toBe('Show password');
    const box = await toggle.boundingBox();
    expect([box?.width, box?.height]).toEqual([44, 44]);
    await checkAndShoot(page, 'password-hidden');
    if (name === 'phone') await toggle.tap();
    else await toggle.click();
    expect(await password.getAttribute('type')).toBe('text');
    expect(await password.inputValue()).toBe('not-the-password');
    expect(await toggle.getAttribute('aria-pressed')).toBe('true');
    expect(await toggle.getAttribute('aria-label')).toBe('Hide password');
    await checkAndShoot(page, 'password-shown');
    await page.getByRole('button', { name: 'Sign in' }).click();
    expect(await password.getAttribute('type')).toBe('password');

    for (const list of blocked) expect(list).toEqual([]);
  }, 180_000);

  it('the item page header: one status, for a manager and an employee; "± Update"', async () => {
    const manager = await newPage();
    const { companyId } = await managerWithCompany(
      manager,
      site.url,
      `polish-${name}@example.com`,
      'Harbour Signs',
    );
    await seedItems(env, companyId, [{ id: LOW, name: 'Black ink', quantity: 2, minQuantity: 5 }]);
    const itemUrl = `${site.url}/c/items/item/?item=${LOW}&company=${companyId}`;
    await manager.goto(`${site.url}/c/members/?company=${companyId}`);
    const employee = await newPage();
    await inviteAndAccept(manager, employee, `polish-staff-${name}@example.com`, 'Sam Staff');

    for (const [who, page] of [
      ['manager', manager],
      ['employee', employee],
    ] as const) {
      await page.goto(itemUrl);
      const heading = page.getByRole('heading', { level: 1, name: 'Black ink' });
      await heading.waitFor();
      // The status under the name, once; none in the stock card.
      expect(await page.locator('main').getByText('Low stock', { exact: true }).count()).toBe(1);
      expect(
        await page
          .getByRole('region', { name: 'Stock', exact: true })
          .getByText('Low stock', { exact: true })
          .count(),
      ).toBe(0);
      const update = page.getByRole('button', { name: 'Update', exact: true });
      // "+ / −" before it (D-119): an icon, so the text is "Update".
      expect(await update.innerText()).toMatch(/^\s*Update$/);
      expect(await update.locator('svg[data-icon="plus-slash-minus"]').count()).toBe(1);
      await checkAndShoot(page, `item-header-${who}`);
    }

    for (const list of blocked) expect(list).toEqual([]);
  }, 240_000);
});
