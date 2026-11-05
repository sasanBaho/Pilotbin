import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { categoryDocSchema, nameKey } from '@pilotbin/shared';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import type { Browser, BrowserContext, Locator, Page } from 'playwright-core';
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
import { itemDoc } from '../support/items';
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
 * E2E journey 18: items polish 2 (D-119), at 390 px (touch) and 1280 px, light and dark. The row
 * menu's Archive item (D-154; managers only; a confirmation; restorable; Cancel back on "⋯");
 * an item page leaving unset fields out; Add item with the square photo tile first, the × on
 * removable fields, "Add field", the red asterisks and no Decimals, the removal remembered; the
 * "+ / −" Update icon; the dashboard's Add item, off with why in a read-only company. D-146: no
 * Decimals on Edit or a copy (which takes its unit's precision), "Decimal places" in "Other…", and
 * no "No SKU" in the list (the category alone on phones; no line with neither).
 */
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false },
} as const;
const DAY = 86_400_000;
const TAPE = 'polishTapeAAAAAAAAA1';
const GLUE = 'polishGlueAAAAAAAAA1';
const PEN = 'polishPenAAAAAAAAAA1';
const PAINT = 'polishPaintAAAAAAAA1';
const RAG = 'polishRagAAAAAAAAAA1';
const INKS = 'catInksAAAAAAAAAAAA1';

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

describe.each(Object.entries(DEVICES))(
  'journey 18 (items polish 2, D-119) at %s',
  (name, device) => {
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
    async function checkAndShoot(page: Page, label: string) {
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme });
        const [scrollWidth, clientWidth] = await pageWidths(page);
        expect(scrollWidth, label).toBe(clientWidth);
        expect(await axeViolations(page), label).toEqual([]);
        await reviewShot(page, `polish2-${label}-${width}-${colorScheme}`);
      }
      await page.emulateMedia({ colorScheme: 'light' });
    }

    const tap = async (target: Locator) => {
      if (name === 'phone') await target.tap();
      else await target.click();
    };
    const box = async (target: Locator) =>
      (await target.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };

    it('delete from the row, unset fields hidden, Add item’s tile and fields, the dashboard button', async () => {
      const manager = await newPage();
      const { companyId } = await managerWithCompany(
        manager,
        site.url,
        `polish2-${name}@example.com`,
        'Harbour Lights',
      );
      const at = (page: string, extra = '') =>
        `${site.url}/c/${page}/?company=${companyId}${extra}`;
      await manager.goto(at('members'));
      const employee = await newPage();
      await inviteAndAccept(manager, employee, `polish2-staff-${name}@example.com`, 'Sam Staff');
      await asAdmin(env, async (db) => {
        // Tape: no supplier, location, order link, reorder level or description.
        await setDoc(
          doc(db, `companies/${companyId}/items/${TAPE}`),
          itemDoc({ name: 'Tape', quantity: 9, minQuantity: null }),
        );
        await setDoc(
          doc(db, `companies/${companyId}/items/${GLUE}`),
          itemDoc({ name: 'Glue', quantity: 2, minQuantity: 5 }),
        );
        // As if added through the app: the company counts its active items (plan limit).
        await updateDoc(doc(db, `companies/${companyId}/meta/usage`), { itemCount: 2 });
      });

      // The row menu: Archive item for a manager, never for an employee.
      await manager.goto(at('items'));
      const more = manager.getByRole('button', { name: 'More actions for Tape' });
      await tap(more);
      expect(await manager.getByRole('menuitem').allInnerTexts()).toEqual([
        'Stock count request',
        'Report low stock',
        'Duplicate',
        'Archive item',
      ]);
      await checkAndShoot(manager, 'row-menu-manager');
      await employee.goto(at('items'));
      await tap(employee.getByRole('button', { name: 'More actions for Tape' }));
      expect(await employee.getByRole('menuitem').allInnerTexts()).toEqual([
        'Report low stock',
        'Duplicate',
      ]);
      await checkAndShoot(employee, 'row-menu-employee');

      // The confirmation; Cancel returns to "⋯"; Archive item archives (the item and its history stay).
      await tap(manager.getByRole('menuitem', { name: 'Archive item' }));
      const dialog = manager.getByRole('dialog', { name: 'Archive “Tape”?' });
      await dialog
        .getByText(
          'Archiving hides the item from your lists and keeps all its history. Its SKU stays reserved. A manager can restore it from Archived.',
        )
        .waitFor();
      await checkAndShoot(manager, 'archive-confirm');
      await tap(dialog.getByRole('button', { name: 'Cancel' }));
      await more.and(manager.locator(':focus')).waitFor();
      await tap(more);
      await tap(manager.getByRole('menuitem', { name: 'Archive item' }));
      await tap(dialog.getByRole('button', { name: 'Archive item' }));
      await manager
        .getByText(
          'Archived “Tape”. Its history is kept, and a manager can restore it from Archived.',
        )
        .waitFor();
      await manager.getByRole('button', { name: 'More actions for Tape' }).waitFor({
        state: 'detached',
      });
      await asAdmin(env, async (db) => {
        const tape = await getDoc(doc(db, `companies/${companyId}/items/${TAPE}`));
        expect(tape.exists()).toBe(true);
        expect(tape.get('status')).toBe('archived');
      });
      await manager.goto(at('items', '&show=archived'));
      await manager.getByRole('link', { name: /^Tape/ }).waitFor();

      // The item page: unset fields are left out.
      await manager.goto(`${site.url}/c/items/item/?item=${GLUE}&company=${companyId}`);
      const details = manager.getByRole('region', { name: 'Details' });
      await details.getByText('Minimum', { exact: true }).waitFor();
      for (const unset of ['Supplier', 'Location', 'Order link', 'Reorder up to', 'Description']) {
        expect(await details.getByText(unset, { exact: true }).count(), unset).toBe(0);
      }
      expect(await details.getByText('Not set').count()).toBe(0);
      // "+ / −" on Update; its name is "Update".
      const update = manager.getByRole('button', { name: 'Update', exact: true });
      expect(await update.locator('svg[data-icon="plus-slash-minus"]').count()).toBe(1);
      await checkAndShoot(manager, 'item-unset-hidden');

      // Add item: the photo tile first, square, beside Name; asterisks; no Decimals.
      await manager.goto(at('items/new'));
      const tile = manager.getByRole('button', { name: 'Choose a photo' });
      await tile.waitFor();
      expect((await tile.innerText()).trim()).toBe('Choose a photo');
      // Square, on the dark item card beside Name (D-130): 96 px on phones, 132 px on desktop.
      const [t, n] = [await box(tile), await box(manager.getByLabel('Name', { exact: true }))];
      expect(Math.abs(t.width - t.height)).toBeLessThanOrEqual(1);
      expect(t.width).toBeCloseTo(name === 'phone' ? 96 : 132, 0);
      expect(t.x + t.width).toBeLessThanOrEqual(n.x);
      const fits = await tile.evaluate((el) => {
        const e = el as unknown as {
          scrollWidth: number;
          clientWidth: number;
          scrollHeight: number;
          clientHeight: number;
        };
        return e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight;
      });
      expect(fits).toBe(true);
      expect(await manager.getByLabel('Decimals').count()).toBe(0);
      for (const label of ['Order link', 'SKU', 'Description']) {
        const remove = manager.getByRole('button', { name: `Remove ${label}` });
        const r = await box(remove);
        expect(Math.min(r.width, r.height)).toBeGreaterThanOrEqual(44);
      }
      expect(await manager.getByRole('button', { name: 'Remove Name' }).count()).toBe(0);
      const mark = manager.locator('[data-required-mark]');
      expect(await mark.count()).toBe(1);
      expect(await manager.getByLabel('Name', { exact: true }).getAttribute('aria-required')).toBe(
        'true',
      );
      await checkAndShoot(manager, 'add-item');

      // Take SKU off: "Add field" lists it; it stays off on this device after a reload.
      await tap(manager.getByRole('button', { name: 'Remove SKU' }));
      expect(await manager.getByLabel('SKU', { exact: true }).count()).toBe(0);
      const addField = manager.getByRole('button', { name: 'Add field' });
      await addField.and(manager.locator(':focus')).waitFor();
      await tap(addField);
      expect(await manager.getByRole('menuitem').allInnerTexts()).toEqual(['SKU']);
      await manager.getByRole('menuitem', { name: 'SKU' }).scrollIntoViewIfNeeded();
      await checkAndShoot(manager, 'add-field-menu');
      await manager.keyboard.press('Escape');
      await manager.reload();
      await manager.getByRole('button', { name: 'Choose a photo' }).waitFor();
      expect(await manager.getByLabel('SKU', { exact: true }).count()).toBe(0);
      // Save without it: nothing for SKU is sent, and the item opens.
      await manager.getByLabel('Name', { exact: true }).fill('Brush');
      await manager.getByRole('button', { name: 'Add item' }).click();
      await manager.getByRole('heading', { level: 1, name: 'Brush' }).waitFor();

      // The dashboard's Add item: the Items page's own button.
      await manager.goto(at('dashboard'));
      await manager.getByRole('link', { name: /^\d+ Active items?$/ }).waitFor();
      const add = manager
        .getByRole('link', { name: 'Add item' })
        .and(manager.locator(name === 'phone' ? '.fixed' : ':not(.fixed)'));
      expect(await add.first().isVisible()).toBe(true);
      await checkAndShoot(manager, 'dashboard-add-item');

      // Read-only: off, with why.
      await asAdmin(env, async (db) => {
        await updateDoc(doc(db, `companies/${companyId}/billing/subscription`), {
          status: 'trial_expired',
          trialEndsAt: Timestamp.fromMillis(Date.now() - DAY),
        });
      });
      await manager.goto(at('dashboard'));
      const off = manager.getByRole('button', { name: 'Add item' });
      await off.waitFor();
      expect(await off.isDisabled()).toBe(true);
      expect(await manager.getByRole('link', { name: 'Add item' }).count()).toBe(0);
      await manager
        .getByText('Your trial has ended, so adding items is turned off. You can still view them.')
        .first()
        .waitFor();
      await checkAndShoot(manager, 'dashboard-add-item-read-only');
      // And the row menu: Archive item off, with why. Until the access mode has loaded (a
      // getEntitlement call, slow on a CI runner), writes stay on (D-068), so wait for the
      // read-only state itself, then for the attribute: no sleeps.
      await manager.goto(at('items'));
      await manager.getByText('Your trial has ended.').first().waitFor();
      await tap(manager.getByRole('button', { name: 'More actions for Glue' }));
      const del = manager.getByRole('menuitem', { name: /^Archive item/ });
      await expect.poll(() => del.getAttribute('aria-disabled'), { timeout: 15_000 }).toBe('true');
      expect(await del.innerText()).toContain('archiving items is turned off');

      for (const list of blocked) expect(list).toEqual([]);
    }, 300_000);

    it('D-146: no Decimals on Edit or a copy, "Decimal places" in Other…, no "No SKU" in the list', async () => {
      const manager = await newPage();
      const { companyId, uid } = await managerWithCompany(
        manager,
        site.url,
        `polish2-units-${name}@example.com`,
        'Harbour Units',
      );
      const at = (page: string, extra = '') =>
        `${site.url}/c/${page}/?company=${companyId}${extra}`;
      const created = Timestamp.fromMillis(Date.UTC(2026, 9, 1));
      await asAdmin(env, async (db) => {
        await setDoc(
          doc(db, `companies/${companyId}/categories/${INKS}`),
          categoryDocSchema.parse({
            name: 'Inks',
            nameLower: nameKey('Inks'),
            status: 'active',
            createdAt: created,
            createdBy: uid,
            updatedAt: created,
            version: 1,
          }),
        );
        await setDoc(
          doc(db, `companies/${companyId}/items/${PEN}`),
          itemDoc({ name: 'Pen', sku: 'PEN-1', categoryId: INKS }),
        );
        // Paint: litres (2 decimal places) with 1 set by hand before D-146; no SKU.
        await setDoc(doc(db, `companies/${companyId}/items/${PAINT}`), {
          ...itemDoc({ name: 'Paint', categoryId: INKS, quantity: 4 }),
          unit: 'litre',
          precision: 1,
        });
        // Rag: neither a category nor a SKU.
        await setDoc(doc(db, `companies/${companyId}/items/${RAG}`), itemDoc({ name: 'Rag' }));
        await updateDoc(doc(db, `companies/${companyId}/meta/usage`), { itemCount: 3 });
      });

      // The list: a SKU shows; no "No SKU"; Paint's line is the category alone, on phones only
      // (desktop has a Category column); Rag has no line under its name.
      await manager.goto(at('items'));
      const row = (item: string) => manager.getByRole('link', { name: new RegExp(`^${item}`) });
      await row('Pen').waitFor();
      expect(await manager.getByText('No SKU').count()).toBe(0);
      expect(await row('Pen').locator('[data-item-meta]').innerText()).toContain('PEN-1');
      const paintLine = row('Paint').locator('[data-item-meta]');
      if (name === 'phone') expect(await paintLine.innerText()).toBe('Inks');
      else expect(await paintLine.isVisible()).toBe(false);
      expect(await row('Rag').locator('[data-item-meta]').count()).toBe(0);
      await checkAndShoot(manager, 'list-no-sku');

      // Edit (a manager): the unit is offered, Decimals is not.
      await manager.goto(`${site.url}/c/items/edit/?item=${PAINT}&company=${companyId}`);
      await manager.getByLabel('Unit', { exact: true }).waitFor();
      expect(await manager.getByLabel('Decimals').count()).toBe(0);
      await checkAndShoot(manager, 'edit-no-decimals');

      // "Other…": the new unit's decimal places, in plain words; Cancel changes nothing.
      await manager.getByLabel('Unit', { exact: true }).selectOption('__other__');
      const other = manager.getByRole('dialog', { name: 'Another unit' });
      await other.getByLabel('Decimal places').waitFor();
      await other.getByText('0 for whole pieces, 2 for litres or metres.').waitFor();
      await checkAndShoot(manager, 'other-unit-decimal-places');
      await tap(other.getByRole('button', { name: 'Cancel' }));

      // Duplicate Paint: no Decimals; the copy takes litre's 2, not Paint's hand-set 1.
      await manager.goto(at('items'));
      await tap(manager.getByRole('button', { name: 'More actions for Paint' }));
      await tap(manager.getByRole('menuitem', { name: 'Duplicate' }));
      await manager.getByLabel('Name', { exact: true }).waitFor();
      expect(await manager.getByLabel('Name', { exact: true }).inputValue()).toBe('Paint (copy)');
      expect(await manager.getByLabel('Decimals').count()).toBe(0);
      await checkAndShoot(manager, 'duplicate-no-decimals');
      await manager.getByRole('button', { name: 'Add item' }).click();
      await manager.getByRole('heading', { level: 1, name: 'Paint (copy)' }).waitFor();
      await asAdmin(env, async (db) => {
        const copies = await getDocs(
          query(
            collection(db, `companies/${companyId}/items`),
            where('name', '==', 'Paint (copy)'),
          ),
        );
        expect(
          copies.docs.map((d) => `${String(d.get('unit'))}:${String(d.get('precision'))}`),
        ).toEqual(['litre:2']);
        // The original keeps its stored precision (data left as it is).
        expect(
          (await getDoc(doc(db, `companies/${companyId}/items/${PAINT}`))).get('precision'),
        ).toBe(1);
      });

      for (const list of blocked) expect(list).toEqual([]);
    }, 300_000);
  },
);
