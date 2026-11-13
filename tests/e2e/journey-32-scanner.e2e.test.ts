import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { qrRuns } from '../../apps/web/features/labels/qr-code';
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
import { agreedUser, axeViolations, PASSWORD } from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 32 (D-179 §9, D-185): the in-app scanner with Chrome's fake camera, which plays a
 * Y4M video of a label made here. On a phone (touch, narrow) an employee taps Scan in the bottom
 * bar and the camera starts by itself, landing on the item; on a desktop, after Start camera, a label of another company's item says "not found in this company" and names
 * nothing of it. The reader is whichever this Chrome has: on GitHub's Linux runner there is no
 * native BarcodeDetector, so it is the WebAssembly ponyfill, served from the build itself.
 */
let env: RulesTestEnvironment;
let site: { url: string; close: () => Promise<void> };

const DIR = join(REPO_ROOT, 'coverage/e2e/camera');
const NOT_FOUND = 'This item was not found in this company.';

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  site = await serveStaticSite();
  mkdirSync(DIR, { recursive: true });
});

afterAll(async () => {
  await site.close();
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await clearAuth();
  await seedConfig(env);
});

/**
 * A still video (YUV 4:2:0, 640 × 480) of the QR for `url`, dark on white, 8 px a module, with
 * its quiet zone: what the phone's camera would see of a label held up to it.
 */
function labelVideo(url: string, file: string): string {
  const width = 640;
  const height = 480;
  const { size, runs } = qrRuns(url);
  const scale = 8;
  const left = Math.floor((width - size * scale) / 2);
  const top = Math.floor((height - size * scale) / 2);
  const luma = Buffer.alloc(width * height, 235);
  for (const [x, y, w] of runs) {
    for (let row = 0; row < scale; row += 1) {
      const start = (top + y * scale + row) * width + left + x * scale;
      luma.fill(16, start, start + w * scale);
    }
  }
  const chroma = Buffer.alloc((width * height) / 2, 128);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), luma, chroma]);
  const path = join(DIR, file);
  writeFileSync(
    path,
    Buffer.concat([
      Buffer.from(`YUV4MPEG2 W${String(width)} H${String(height)} F5:1 Ip A1:1 C420jpeg\n`),
      frame,
      frame,
    ]),
  );
  return path;
}

async function cameraBrowser(video: string): Promise<Browser> {
  return launchChrome([
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    `--use-file-for-fake-video-capture=${video}`,
  ]);
}

async function companyWithItem(prefix: string, name: string, itemName: string) {
  const manager = await agreedUser(`${prefix}-manager@example.com`, 'Morgan Manager');
  const created = await call(
    'createCompany',
    { name, timezone: 'America/Toronto', requestId: crypto.randomUUID() },
    manager.idToken,
  );
  expect(created.status, JSON.stringify(created.body)).toBe(200);
  const { companyId } = created.body.result as { companyId: string };
  const res = await call(
    'createItem',
    {
      companyId,
      requestId: crypto.randomUUID(),
      item: {
        name: itemName,
        categoryId: null,
        supplierId: null,
        locationId: null,
        unit: { label: 'each' },
        precision: 0,
        quantity: 12,
        minQuantity: null,
        custom: {},
      },
    },
    manager.idToken,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { manager, companyId, itemId: (res.body.result as { id: string }).id };
}

async function employeeOf(companyId: string, managerToken: string, email: string) {
  const sent = await call('inviteMember', { companyId, email, role: 'employee' }, managerToken);
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  const { inviteId, token } = sent.body.result as { inviteId: string; token: string };
  const employee = await agreedUser(email, 'Ellis Employee');
  const joined = await call('acceptInvite', { companyId, inviteId, token }, employee.idToken);
  expect(joined.status, JSON.stringify(joined.body)).toBe(200);
  return employee;
}

/**
 * A phone (D-185: a coarse pointer and the narrow layout, so the camera starts as Scan opens) or
 * a desktop (Start camera, as before).
 */
const MODES = {
  phone: { viewport: VIEWPORTS.phone, hasTouch: true, isMobile: true },
  desktop: { viewport: VIEWPORTS.desktop, hasTouch: false, isMobile: false },
} as const;

async function signIn(browser: Browser, email: string, mode: keyof typeof MODES) {
  const context = await browser.newContext(MODES[mode]);
  const blocked = await guardNetwork(context);
  const page = await context.newPage();
  await page.goto(`${site.url}/login/`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => url.pathname === '/c/dashboard/');
  return { page, blocked };
}

async function openScanner(page: Page, mode: keyof typeof MODES) {
  await page
    .getByRole('navigation', { name: 'Company' })
    .getByRole('link', { name: 'Scan' })
    .click();
  await page.getByRole('heading', { level: 1, name: 'Scan' }).waitFor();
  if (mode === 'desktop') {
    expect(await axeViolations(page)).toEqual([]);
    await page.getByRole('button', { name: 'Start camera' }).click();
  }
}

describe('journey 32 (the in-app scanner)', () => {
  it('on a phone, an employee scans a label of their company: the camera starts by itself, straight to the item', async () => {
    const harbor = await companyWithItem('cam-a', 'Harbor Print Co.', 'Black ink');
    const employee = await employeeOf(
      harbor.companyId,
      harbor.manager.idToken,
      'cam-a-employee@example.com',
    );
    const browser = await cameraBrowser(
      labelVideo(`${site.url}/i/?id=${harbor.itemId}`, 'harbor.y4m'),
    );
    try {
      const { page, blocked } = await signIn(browser, employee.email, 'phone');
      // A phone (D-185): no Start camera, a Close button, and nothing to type while it runs.
      expect(
        await page.evaluate(
          () =>
            (
              globalThis as unknown as { matchMedia: (q: string) => { matches: boolean } }
            ).matchMedia('(pointer: coarse) and (max-width: 1023.98px)').matches,
        ),
      ).toBe(true);
      await openScanner(page, 'phone');
      await page.getByRole('button', { name: 'Close' }).waitFor();
      expect(await page.getByRole('button', { name: 'Start camera' }).count()).toBe(0);
      expect(await page.getByRole('searchbox').count()).toBe(0);
      await page.waitForURL(
        (url) =>
          url.pathname === '/c/items/item/' &&
          url.searchParams.get('item') === harbor.itemId &&
          url.searchParams.get('company') === harbor.companyId &&
          url.searchParams.get('from') === 'scan',
        { timeout: 30_000 },
      );
      await page.getByRole('heading', { level: 1, name: 'Black ink' }).waitFor();
      expect(blocked).toEqual([]);
    } finally {
      await browser.close();
    }
  });

  it('on a desktop (Start camera), a label of another company’s item: "not found in this company", nothing of theirs', async () => {
    const harbor = await companyWithItem('cam-b', 'Harbor Print Co.', 'Black ink');
    const other = await companyWithItem('cam-c', 'Bayside Bakery', 'Flour');
    const browser = await cameraBrowser(
      labelVideo(`${site.url}/i/?id=${other.itemId}`, 'bayside.y4m'),
    );
    try {
      const { page, blocked } = await signIn(browser, harbor.manager.email, 'desktop');
      await openScanner(page, 'desktop');
      await page.getByRole('alert').filter({ hasText: NOT_FOUND }).waitFor({ timeout: 30_000 });
      const text = await page.locator('main').innerText();
      expect(text).not.toContain('Bayside');
      expect(text).not.toContain('Flour');
      expect(new URL(page.url()).pathname).toBe('/c/scan/');
      expect(await page.getByRole('button', { name: 'Scan again' }).isVisible()).toBe(true);
      expect(await axeViolations(page)).toEqual([]);
      expect(blocked).toEqual([]);
    } finally {
      await browser.close();
    }
  });
});
