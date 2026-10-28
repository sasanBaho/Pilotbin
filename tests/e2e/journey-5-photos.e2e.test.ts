import { mkdirSync, readFileSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { itemDocSchema, type ItemDoc } from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, setDoc, Timestamp } from 'firebase/firestore';
import { listAll, ref } from 'firebase/storage';
import type { Browser, BrowserContext, Page, Route } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asAdmin } from '../support/actors';
import { clearAuth, createUser, markEmailVerified, type TestUser } from '../support/auth-emulator';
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
import { axeViolations, pageWidths, PASSWORD } from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 5, item photos (D-094): in a real browser against the Storage emulator, a manager
 * and an employee add, replace and remove an item's photo; the browser re-encodes it (a
 * portrait photo tagged "turn 90°" arrives upright); the list shows thumbnails; files the
 * browser can't open are refused in plain words; Add item with a photo whose upload fails says
 * "Item saved, photo failed, try again" and the retry works; an archived item shows its photo
 * with no controls. Real static export, test emulators only.
 */
let env: RulesTestEnvironment;
let site: { url: string; close: () => Promise<void> };
let browser: Browser;

const FIXTURES = `${REPO_ROOT}tests/e2e/fixtures/`;
const LANDSCAPE = readFileSync(`${FIXTURES}landscape.jpg`);
const PORTRAIT = readFileSync(`${FIXTURES}portrait-orientation-6.jpg`);
const BUCKET = `${PROJECT_ID}.appspot.com`;
const STORAGE_ORIGIN = `http://${emulators.storage.host}:${String(emulators.storage.port)}`;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
    storage: { ...emulators.storage, rules: readRepoFile('firebase/storage.rules') },
  });
  site = await serveStaticSite();
  browser = await launchChrome();
});

afterAll(async () => {
  await browser.close();
  await site.close();
  await env.cleanup();
});

async function login(page: Page, email: string) {
  await page.goto(`${site.url}/login/`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // A company opens on Home (D-117); Items is one tap from there.
  await page.waitForURL((url) => url.pathname === '/c/dashboard/');
  await page
    .getByRole('navigation', { name: 'Company' })
    .getByRole('link', { name: 'Items' })
    .click();
  await page.waitForURL((url) => url.pathname === '/c/items/');
}

interface Setup {
  companyId: string;
  itemId: string;
  manager: TestUser;
  managerEmail: string;
  employeeEmail: string;
}

async function setup(name: string): Promise<Setup> {
  const managerEmail = `photos-${name}@example.com`;
  const manager = await markEmailVerified(await createUser(managerEmail, 'Morgan Manager'));
  const created = await call(
    'createCompany',
    { name: 'Harbor Bakery', timezone: 'America/Toronto', requestId: crypto.randomUUID() },
    manager.idToken,
  );
  const companyId = (created.body.result as { companyId: string }).companyId;
  const employeeEmail = `photos-staff-${name}@example.com`;
  const employee = await markEmailVerified(await createUser(employeeEmail, 'Bob Employee'));
  const joined = Timestamp.now();
  await asAdmin(env, async (db) => {
    await setDoc(doc(db, `companies/${companyId}/members/${employee.uid}`), {
      uid: employee.uid,
      email: employeeEmail,
      displayName: 'Bob Employee',
      role: 'employee',
      status: 'active',
      joinedAt: joined,
      invitedBy: manager.uid,
    });
    await setDoc(doc(db, `users/${employee.uid}/memberships/${companyId}`), {
      companyId,
      companyName: 'Harbor Bakery',
      role: 'employee',
      status: 'active',
      joinedAt: joined,
    });
  });
  const item = await call(
    'createItem',
    {
      companyId,
      requestId: crypto.randomUUID(),
      item: {
        name: 'Tiramisu',
        categoryId: null,
        supplierId: null,
        locationId: null,
        unit: { label: 'box' },
        precision: 0,
        quantity: 12,
        minQuantity: 4,
        custom: {},
      },
    },
    manager.idToken,
  );
  expect(item.status).toBe(200);
  const itemId = (item.body.result as { id: string }).id;
  return { companyId, itemId, manager, managerEmail, employeeEmail };
}

async function openItem(page: Page, s: Setup, itemId = s.itemId) {
  await page.goto(`${site.url}/c/items/item/?item=${itemId}&company=${s.companyId}`);
  await page.getByRole('heading', { level: 1 }).waitFor();
}

async function adminItem(s: Setup, itemId = s.itemId): Promise<ItemDoc> {
  let data: unknown;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, `companies/${s.companyId}/items/${itemId}`))).data();
  });
  return itemDocSchema.parse(data);
}

async function photoFiles(s: Setup, itemId = s.itemId): Promise<string[]> {
  let found: string[] = [];
  await env.withSecurityRulesDisabled(async (ctx) => {
    const folder = await listAll(
      ref(ctx.storage(`gs://${BUCKET}`), `companies/${s.companyId}/items/${itemId}/photos`),
    );
    const nested = await Promise.all(folder.prefixes.map((p) => listAll(p)));
    found = nested.flatMap((n) => n.items.map((i) => i.name)).sort();
  });
  return found;
}

const fileInput = (page: Page) => page.locator('input[type="file"][aria-label="Photo file"]');
const pickFile = (page: Page, name: string, mimeType: string, buffer: Buffer) =>
  fileInput(page).setInputFiles({ name, mimeType, buffer });
const said = (page: Page, text: string) =>
  page.getByRole('status').filter({ hasText: text }).waitFor({ timeout: 30_000 });
/** The item page's thumbnail (D-099): a button that opens the viewer; its image is decorative. */
const photo = (page: Page) =>
  page.getByRole('button', { name: 'View the photo of Tiramisu' }).locator('img');
/** Chooses an item from the Photo menu (D-099). */
const photoMenu = async (page: Page, item: string) => {
  await page.getByRole('button', { name: 'Photo options for Tiramisu' }).click();
  await page.getByRole('menuitem', { name: item }).click();
};

/** The stored photo, decoded in the page: its size and whether its top half is red. */
async function storedPicture(page: Page, url: string) {
  return page.evaluate(async (src) => {
    const scope = globalThis as unknown as {
      fetch: (u: string) => Promise<{ blob: () => Promise<unknown> }>;
      createImageBitmap: (b: unknown) => Promise<{ width: number; height: number }>;
      OffscreenCanvas: new (
        w: number,
        h: number,
      ) => {
        getContext: (k: '2d') => {
          drawImage: (b: unknown, x: number, y: number) => void;
          getImageData: (x: number, y: number, w: number, h: number) => { data: number[] };
        };
      };
    };
    const bitmap = await scope.createImageBitmap(await (await scope.fetch(src)).blob());
    const ctx = new scope.OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const top = ctx.getImageData(Math.floor(bitmap.width / 2), 4, 1, 1).data;
    const bottom = ctx.getImageData(Math.floor(bitmap.width / 2), bitmap.height - 4, 1, 1).data;
    return {
      width: bitmap.width,
      height: bitmap.height,
      redOnTop: (top[0] ?? 0) > (top[2] ?? 0) + 60 && (bottom[2] ?? 0) > (bottom[0] ?? 0) + 60,
    };
  }, url);
}

describe.each(Object.entries(VIEWPORTS))('journey 5 (item photos) on %s', (name, viewport) => {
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
    await env.clearStorage();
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
    expect(blocked.flat()).toEqual([]);
  });

  it('a manager adds, replaces (a portrait photo arrives upright) and removes a photo; the list shows the thumbnail', async () => {
    const s = await setup(name);
    const page = await newPage();
    await login(page, s.managerEmail);
    await openItem(page, s);
    await page.getByText('No photo yet').waitFor();
    expect(await axeViolations(page)).toEqual([]);

    await pickFile(page, 'cake.jpg', 'image/jpeg', LANDSCAPE);
    await said(page, 'Photo added.');
    await photo(page).waitFor();
    const added = await adminItem(s);
    expect(added.photo).toMatchObject({ width: 64, height: 48 });
    expect(await photo(page).getAttribute('src')).toBe(added.photo?.thumbUrl);
    expect(added.photo?.url.startsWith(`${STORAGE_ORIGIN}/v0/b/${BUCKET}/o/`)).toBe(true);
    // The full photo opens in the viewer.
    await page.getByRole('button', { name: 'View the photo of Tiramisu' }).click();
    const viewer = page.getByRole('dialog', { name: 'Photo of Tiramisu' });
    expect(await viewer.getByRole('img', { name: 'Tiramisu' }).getAttribute('src')).toBe(
      added.photo?.url,
    );
    await viewer.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Photo options for Tiramisu' }).click();
    expect(await page.getByRole('menuitem', { name: 'Replace photo' }).isVisible()).toBe(true);
    await page.keyboard.press('Escape');
    expect(await axeViolations(page)).toEqual([]);
    const [scrollWidth, clientWidth] = await pageWidths(page);
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);

    // The list: the thumbnail in the row, at its fixed size.
    await page.goto(`${site.url}/c/items/?company=${s.companyId}`);
    const thumb = page.locator(`img[src="${added.photo?.thumbUrl ?? ''}"]`);
    await thumb.waitFor();
    expect(await thumb.getAttribute('loading')).toBe('lazy');
    expect((await thumb.boundingBox())?.width).toBe(name === 'phone' ? 44 : 40);
    expect(await axeViolations(page)).toEqual([]);

    // Replace with a portrait photo whose Exif says "turn 90°": stored upright, 32 × 64.
    await openItem(page, s);
    await pickFile(page, 'portrait.jpg', 'image/jpeg', PORTRAIT);
    await said(page, 'Photo replaced.');
    const replaced = await adminItem(s);
    expect(replaced.photo).toMatchObject({ width: 32, height: 64 });
    expect(await storedPicture(page, replaced.photo?.url ?? '')).toEqual({
      width: 32,
      height: 64,
      redOnTop: true,
    });
    expect(replaced.version).toBe(added.version);
    expect(await photoFiles(s)).toEqual(['photo.jpg', 'thumb.jpg']);

    // Remove, after a confirmation.
    await photoMenu(page, 'Remove photo');
    const dialog = page.getByRole('dialog');
    await dialog.getByText('Remove the photo of “Tiramisu”?').waitFor();
    await dialog.getByRole('button', { name: 'Remove photo' }).click();
    await said(page, 'Photo removed.');
    await page.getByText('No photo yet').waitFor();
    expect((await adminItem(s)).photo).toBeUndefined();
    expect(await photoFiles(s)).toEqual([]);
    expect(await axeViolations(page)).toEqual([]);
  });

  it('an employee does the same, and files the browser can’t open are refused in plain words', async () => {
    const s = await setup(name);
    const page = await newPage();
    await login(page, s.employeeEmail);
    await openItem(page, s);

    await pickFile(page, 'notes.txt', 'text/plain', Buffer.from('not a photo'));
    await page
      .getByRole('alert')
      .filter({ hasText: "This file isn't a picture this browser can open." })
      .waitFor();
    // Chrome can't decode HEIC: the HEIC message, not the generic one.
    await pickFile(
      page,
      'IMG_0001.HEIC',
      'image/heic',
      Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(64)]),
    );
    await page
      .getByRole('alert')
      .filter({ hasText: "This browser can't open HEIC photos." })
      .waitFor();
    expect(await axeViolations(page)).toEqual([]);

    await pickFile(page, 'cake.jpg', 'image/jpeg', LANDSCAPE);
    await said(page, 'Photo added.');
    expect((await adminItem(s)).photo?.uploadedBy).not.toBe(s.manager.uid);
    await pickFile(page, 'portrait.jpg', 'image/jpeg', PORTRAIT);
    await said(page, 'Photo replaced.');
    await photoMenu(page, 'Remove photo');
    await page.getByRole('dialog').getByRole('button', { name: 'Remove photo' }).click();
    await said(page, 'Photo removed.');
    expect(await photoFiles(s)).toEqual([]);
  });

  it('Add item with a photo whose upload fails: "Item saved, photo failed, try again"; Try again works', async () => {
    const s = await setup(name);
    const page = await newPage();
    await login(page, s.managerEmail);
    await page.goto(`${site.url}/c/items/new/?company=${s.companyId}`);
    await page.getByLabel('Name').fill('Cannoli');
    await pickFile(page, 'cake.jpg', 'image/jpeg', LANDSCAPE);
    // The chosen photo fills the tile, which then says "Change photo" (D-119).
    await page.locator('[data-photo-tile] img').waitFor();
    await page.getByRole('button', { name: 'Change photo' }).waitFor();
    expect(await axeViolations(page)).toEqual([]);

    // Storage refuses the upload (as when it can't be reached); reads still work.
    const refuse = async (route: Route) => {
      if (route.request().method() === 'GET') await route.continue();
      else await route.fulfill({ status: 403, body: '{"error":{"code":403,"message":"refused"}}' });
    };
    await page.route(`${STORAGE_ORIGIN}/**`, refuse);
    await page.getByRole('button', { name: 'Add item' }).click();
    const alert = page
      .getByRole('alert')
      .filter({ hasText: 'Item saved, photo failed, try again.' });
    await alert.waitFor({ timeout: 30_000 });
    expect(await alert.textContent()).toContain("The photo didn't upload.");
    expect(await axeViolations(page)).toEqual([]);

    // The item is saved, without a photo.
    let items: Array<Record<string, unknown>> = [];
    await asAdmin(env, async (db) => {
      items = (await getDocs(collection(db, `companies/${s.companyId}/items`))).docs.map((d) => ({
        id: d.id,
        ...d.data(),
      }));
    });
    const cannoli = items.find((i) => i['name'] === 'Cannoli');
    expect(cannoli).toBeDefined();
    expect(cannoli?.['photo']).toBeUndefined();

    await page.unroute(`${STORAGE_ORIGIN}/**`, refuse);
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.waitForURL((url) => url.pathname === '/c/items/item/');
    await page.getByRole('button', { name: 'View the photo of Cannoli' }).waitFor();
    const saved = await adminItem(s, String(cannoli?.['id']));
    expect(saved.photo).toMatchObject({ width: 64, height: 48 });
    expect(items.filter((i) => i['name'] === 'Cannoli')).toHaveLength(1);
  });

  it('an archived item shows its photo, with no photo controls', async () => {
    const s = await setup(name);
    const page = await newPage();
    await login(page, s.managerEmail);
    await openItem(page, s);
    await pickFile(page, 'cake.jpg', 'image/jpeg', LANDSCAPE);
    await said(page, 'Photo added.');
    expect(
      (await call('archiveItem', { companyId: s.companyId, id: s.itemId }, s.manager.idToken))
        .status,
    ).toBe(200);
    await openItem(page, s);
    await photo(page).waitFor();
    expect(await page.getByRole('button', { name: /Photo options/ }).count()).toBe(0);
    expect(await fileInput(page).count()).toBe(0);
  });
});
