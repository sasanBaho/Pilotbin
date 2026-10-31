import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { customFieldDocSchema } from '@pilotbin/shared';
import { collection, doc, getDocs, setDoc, Timestamp, type DocumentData } from 'firebase/firestore';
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
 * E2E journey 15: custom fields on some items (D-115), at 390 px (touch) and 1280 px, light and
 * dark. The fields sit under the description; a manager's "Add custom field" opens a panel to use
 * an existing "some" field or create a new one (unticked "Add this custom field to all items"),
 * which then takes its value and is saved with the item. The item page shows the field only on
 * the item that has it, and an empty "all" field as "—". An employee sees the fields and never the
 * button.
 */
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false },
} as const;
const LAMP = 'lampAAAAAAAAAAAAAAA1';
const CABLE = 'cableAAAAAAAAAAAAAA1';
const COLOUR = 'colourAAAAAAAAAAAAA1';
const VOLTAGE = 'voltageAAAAAAAAAAAA1';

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

async function adminList(path: string): Promise<Array<DocumentData & { id: string }>> {
  let docs: Array<DocumentData & { id: string }> = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, path))).docs.map((d) => ({ ...d.data(), id: d.id }));
  });
  return docs;
}

/** Colour on all items (no setting, as before D-115); Voltage only on items that have it. */
async function seed(companyId: string) {
  const at = Timestamp.fromMillis(Date.UTC(2026, 9, 1));
  const field = (label: string, order: number, extra: Record<string, unknown>) =>
    customFieldDocSchema.parse({
      label,
      type: 'text',
      required: false,
      order,
      status: 'active',
      createdAt: at,
      createdBy: 'seedUser0001',
      updatedAt: at,
      version: 1,
      ...extra,
    });
  await asAdmin(env, async (db) => {
    const base = `companies/${companyId}`;
    await setDoc(doc(db, `${base}/customFields/${COLOUR}`), field('Colour', 0, {}));
    await setDoc(
      doc(db, `${base}/customFields/${VOLTAGE}`),
      field('Voltage', 1, { appliesTo: 'some' }),
    );
    await setDoc(doc(db, `${base}/items/${LAMP}`), {
      ...itemDoc({ name: 'Desk lamp' }),
      custom: { [VOLTAGE]: '230 V' },
    });
    await setDoc(doc(db, `${base}/items/${CABLE}`), itemDoc({ name: 'Extension cable' }));
  });
}

describe.each(Object.entries(DEVICES))(
  'journey 15 (custom fields, D-115) at %s',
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
        await reviewShot(page, `fields-${label}-${width}-${colorScheme}`);
      }
      await page.emulateMedia({ colorScheme: 'light' });
    }

    const tap = async (page: Page, target: ReturnType<Page['getByRole']>) => {
      if (name === 'phone') await target.tap();
      else await target.click();
    };
    // The custom fields sit in More details (D-130).
    const itemCard = (page: Page) => page.getByRole('group', { name: 'More details' });
    const panel = (page: Page) => page.getByRole('dialog', { name: 'Add custom field' });

    it('a manager adds fields from the item form; the item page and an employee see the result', async () => {
      const manager = await newPage();
      const { companyId } = await managerWithCompany(
        manager,
        site.url,
        `fields-${name}@example.com`,
        'Harbour Lights',
      );
      await seed(companyId);
      const itemUrl = (id: string) => `${site.url}/c/items/item/?item=${id}&company=${companyId}`;

      // Edit the lamp: Colour (all) and Voltage (it has a value) under the description; the button.
      await manager.goto(`${site.url}/c/items/edit/?item=${LAMP}&company=${companyId}`);
      const button = manager.getByRole('button', { name: 'Add custom field' });
      await button.waitFor();
      expect(
        await itemCard(manager)
          .getByLabel(/^Colour/)
          .count(),
      ).toBe(1);
      expect(
        await itemCard(manager)
          .getByLabel(/^Voltage/)
          .inputValue(),
      ).toBe('230 V');
      await button.scrollIntoViewIfNeeded();
      await checkAndShoot(manager, 'form-button');

      // The panel: nothing to reuse (Voltage is already on the lamp), so it opens on "Create a new
      // field"; "Use an existing field" says why.
      await tap(manager, button);
      const createNew = panel(manager).getByRole('radio', { name: 'Create a new field' });
      await createNew.waitFor();
      expect(await createNew.isChecked()).toBe(true);
      await panel(manager).getByRole('radio', { name: 'Use an existing field' }).check();
      await panel(manager).getByText('Every field that only some items have').waitFor();
      await checkAndShoot(manager, 'panel-existing-none');

      // "Create a new field": the notice, and the all-items box unticked.
      await createNew.check();
      const box = panel(manager).getByRole('checkbox', {
        name: 'Add this custom field to all items',
      });
      expect(await box.isChecked()).toBe(false);
      await panel(manager).getByLabel('Name', { exact: true }).fill('Serial number');
      await checkAndShoot(manager, 'panel-create');
      await tap(manager, panel(manager).getByRole('button', { name: 'Create field' }));
      const serial = itemCard(manager).getByLabel(/^Serial number/);
      await serial.waitFor();
      // Focus is on its input, ready for the value.
      await expect
        .poll(() =>
          serial.evaluate(
            (el) =>
              el ===
              (globalThis as unknown as { document: { activeElement: unknown } }).document
                .activeElement,
          ),
        )
        .toBe(true);
      expect(await panel(manager).count()).toBe(0);
      const [created] = (await adminList(`companies/${companyId}/customFields`)).filter(
        (f) => f['label'] === 'Serial number',
      );
      expect(created).toMatchObject({ appliesTo: 'some', required: false, status: 'active' });
      await serial.fill('SN-0042');
      await manager.getByRole('button', { name: 'Save changes' }).click();
      await manager.getByRole('heading', { level: 1, name: 'Desk lamp' }).waitFor();

      // The lamp's page: Voltage and Serial number with values; Colour, empty, left out (D-119).
      const details = manager.getByRole('region', { name: 'Details' });
      await details.getByText('SN-0042').waitFor();
      expect(await details.getByText('230 V').count()).toBe(1);
      expect(await details.getByText('Colour', { exact: true }).count()).toBe(0);
      await checkAndShoot(manager, 'item-page');

      // The cable: no empty Colour (D-119), no Voltage, no Serial number. On its form, both to add.
      await manager.goto(itemUrl(CABLE));
      await manager.getByRole('heading', { level: 1, name: 'Extension cable' }).waitFor();
      const cable = manager.getByRole('region', { name: 'Details' });
      expect(await cable.getByText('Colour', { exact: true }).count()).toBe(0);
      expect(await cable.getByText('Voltage', { exact: true }).count()).toBe(0);
      expect(await cable.getByText('Serial number', { exact: true }).count()).toBe(0);
      await manager.goto(`${site.url}/c/items/edit/?item=${CABLE}&company=${companyId}`);
      await tap(manager, manager.getByRole('button', { name: 'Add custom field' }));
      const offered = panel(manager).getByRole('list', { name: 'Fields to add' });
      await offered.waitFor();
      expect(await offered.getByRole('button').allInnerTexts()).toEqual([
        expect.stringContaining('Voltage'),
        expect.stringContaining('Serial number'),
      ]);
      await checkAndShoot(manager, 'panel-existing');
      await tap(manager, offered.getByRole('button', { name: /^Voltage/ }));
      await itemCard(manager)
        .getByLabel(/^Voltage/)
        .waitFor();

      // An employee: the fields on the lamp's page, and the button on Add item (D-131).
      await manager.goto(`${site.url}/c/members/?company=${companyId}`);
      const employee = await newPage();
      await inviteAndAccept(manager, employee, `fields-staff-${name}@example.com`, 'Sam Staff');
      await employee.goto(itemUrl(LAMP));
      await employee.getByRole('region', { name: 'Details' }).getByText('SN-0042').waitFor();
      await checkAndShoot(employee, 'employee-item');
      await employee.goto(`${site.url}/c/items/new/?company=${companyId}`);
      await itemCard(employee)
        .getByLabel(/^Colour/)
        .waitFor();
      expect(
        await itemCard(employee)
          .getByLabel(/^(Voltage|Serial number)/)
          .count(),
      ).toBe(0);
      // Every member gets "Add custom field" since D-131.
      await employee.getByRole('button', { name: 'Add custom field' }).waitFor();
      await checkAndShoot(employee, 'employee-form');

      for (const list of blocked) expect(list).toEqual([]);
    }, 300_000);
  },
);
