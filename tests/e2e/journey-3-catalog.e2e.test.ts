import { mkdirSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, getDocs, type DocumentData } from 'firebase/firestore';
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
  axeViolations,
  inviteAndAccept,
  managerWithCompany,
  openSection,
  pageWidths,
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 3, catalog part (TEST_STRATEGY §9, D-072, D-073): a manager adds, edits, archives
 * and restores categories, suppliers and locations; names are unique ignoring case, archived
 * names stay reserved; supplier contact details reach the supplier but never the audit log; an
 * employee has no Catalog link and gets the managers-only notice. Real browser, real static
 * export, test emulators only; no sleeps.
 */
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

async function adminList(path: string): Promise<DocumentData[]> {
  let docs: DocumentData[] = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, path))).docs.map((d) => d.data());
  });
  return docs;
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Company' });
const dialog = (page: Page) => page.getByRole('dialog');

async function addEntry(page: Page, noun: string, fields: Record<string, string>) {
  await page.getByRole('button', { name: `Add ${noun}` }).click();
  for (const [label, value] of Object.entries(fields)) {
    await dialog(page)
      .getByLabel(new RegExp(`^${label}`))
      .fill(value);
  }
  await dialog(page)
    .getByRole('button', { name: `Add ${noun}` })
    .click();
}

describe.each(Object.entries(VIEWPORTS))('journey 3 (catalog) on %s', (name, viewport) => {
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

  it('a manager keeps the three lists; archived names stay reserved; an employee is kept out', async () => {
    const manager = await newPage();
    const { companyId } = await managerWithCompany(
      manager,
      site.url,
      `catalog-${name}@example.com`,
      'Maple Hardware',
    );
    await nav(manager).getByRole('link', { name: 'Catalog' }).click();
    await manager.getByRole('heading', { level: 1, name: 'Catalog' }).waitFor();
    await manager.getByText('No categories yet.').waitFor();
    expect(await axeViolations(manager)).toEqual([]);

    // Categories: add one; the same name in other case and spacing is refused.
    await addEntry(manager, 'category', { Name: 'Paint' });
    await manager.getByRole('status').filter({ hasText: 'Added “Paint”.' }).waitFor();
    await manager.getByRole('list', { name: 'Categories' }).getByText('Paint').waitFor();
    await addEntry(manager, 'category', { Name: '  PAINT ' });
    await dialog(manager)
      .getByRole('alert')
      .filter({ hasText: "There's already a category called “PAINT”." })
      .waitFor();
    await dialog(manager).getByRole('button', { name: 'Cancel' }).click();

    // Suppliers: contact details are stored and shown; clearing one removes it.
    await manager.getByRole('tab', { name: 'Suppliers' }).click();
    await addEntry(manager, 'supplier', {
      Name: 'Acme Paints',
      'Contact name': 'Quentin Zylberstein',
      Email: 'Quentin.Private@Supplier-Example.com',
      Phone: '+1 (647) 555-0187',
      Notes: 'Ask for Quentin',
    });
    await manager
      .getByText('Quentin Zylberstein · quentin.private@supplier-example.com · +1 (647) 555-0187')
      .waitFor();
    expect(await axeViolations(manager)).toEqual([]);
    await manager.getByRole('button', { name: 'Edit Acme Paints' }).click();
    await dialog(manager)
      .getByLabel(/^Phone/)
      .fill('');
    await dialog(manager).getByRole('button', { name: 'Save' }).click();
    await manager.getByRole('status').filter({ hasText: 'Saved “Acme Paints”.' }).waitFor();
    const [supplier] = await adminList(`companies/${companyId}/suppliers`);
    expect(supplier).toMatchObject({
      name: 'Acme Paints',
      email: 'quentin.private@supplier-example.com',
      version: 2,
    });
    expect(supplier).not.toHaveProperty('phone');

    // Archive: the name stays reserved, and the message says an archived supplier has it.
    await manager.getByRole('button', { name: 'More actions for Acme Paints' }).click();
    await manager.getByRole('menuitem', { name: 'Archive' }).click();
    await dialog(manager).getByRole('button', { name: 'Archive' }).click();
    await manager.getByRole('status').filter({ hasText: 'Archived “Acme Paints”.' }).waitFor();
    await addEntry(manager, 'supplier', { Name: 'acme paints' });
    await dialog(manager)
      .getByRole('alert')
      .filter({ hasText: 'An archived supplier already uses the name “acme paints”.' })
      .waitFor();
    await dialog(manager).getByRole('button', { name: 'Cancel' }).click();
    await manager.getByText('Archived suppliers').click();
    await manager.getByRole('button', { name: 'Restore Acme Paints' }).click();
    await manager.getByRole('status').filter({ hasText: 'Restored “Acme Paints”.' }).waitFor();
    await manager.getByRole('list', { name: 'Suppliers' }).getByText('Acme Paints').waitFor();

    // Locations, with notes on two lines; keyboard moves between tabs.
    await manager.getByRole('tab', { name: 'Suppliers' }).focus();
    await manager.keyboard.press('ArrowRight');
    expect(
      await manager.getByRole('tab', { name: 'Locations' }).getAttribute('aria-selected'),
    ).toBe('true');
    await addEntry(manager, 'location', { Name: 'Back room', Notes: 'Shelf A\nShelf B' });
    await manager.getByRole('list', { name: 'Locations' }).getByText('Back room').waitFor();
    const [scrollWidth, clientWidth] = await pageWidths(manager);
    expect(scrollWidth).toBe(clientWidth);

    // The audit log has every action, names only: no contact detail in any form.
    const audit = await adminList(`companies/${companyId}/auditLog`);
    expect(audit.map((e) => e['action'] as string).sort()).toEqual(
      [
        'category.created',
        'company.created',
        'location.created',
        'supplier.archived',
        'supplier.created',
        'supplier.restored',
        'supplier.updated',
      ].sort(),
    );
    const text = JSON.stringify(audit).toLowerCase();
    for (const value of ['quentin', 'zylberstein', 'supplier-example', 'shelf a']) {
      expect(text, value).not.toContain(value);
    }
    expect(text.replace(/[^0-9]/g, '')).not.toContain('6475550187');

    // An employee: no Catalog link; the page itself shows only the notice.
    await openSection(manager, 'Members');
    const employee = await newPage();
    await inviteAndAccept(manager, employee, `catalog-staff-${name}@example.com`, 'Sky Staff');
    await employee.getByRole('link', { name: /^Open / }).click();
    await nav(employee).getByRole('link', { name: 'Items' }).waitFor();
    expect(await nav(employee).getByRole('link', { name: 'Catalog' }).count()).toBe(0);
    await employee.goto(`${site.url}/c/catalog/?company=${companyId}`);
    await employee
      .getByText('Only managers can manage categories, suppliers, locations and custom fields.')
      .waitFor();
    expect(await employee.getByRole('tablist').count()).toBe(0);
    expect(await axeViolations(employee)).toEqual([]);

    for (const list of blocked) expect(list).toEqual([]);
  });

  it('custom fields: a choice list keeps its option IDs through renames; archive and restore', async () => {
    const manager = await newPage();
    const { companyId } = await managerWithCompany(
      manager,
      site.url,
      `fields-${name}@example.com`,
      'Maple Hardware',
    );
    await nav(manager).getByRole('link', { name: 'Catalog' }).click();
    await manager.getByRole('tab', { name: 'Custom fields' }).click();
    await manager.getByText('No custom fields yet.').waitFor();
    expect(await axeViolations(manager)).toEqual([]);

    // A choice list: two options with the same name ignoring case are refused in the form.
    await manager.getByRole('button', { name: 'Add custom field' }).click();
    await dialog(manager).getByLabel('Name', { exact: true }).fill('Finish');
    await dialog(manager).getByLabel('Type', { exact: true }).selectOption('select');
    await dialog(manager).getByLabel('Option 1', { exact: true }).fill('Matte');
    await dialog(manager).getByRole('button', { name: 'Add option' }).click();
    await dialog(manager).getByLabel('Option 2', { exact: true }).fill('Gloss');
    await dialog(manager).getByRole('button', { name: 'Add option' }).click();
    await dialog(manager).getByLabel('Option 3', { exact: true }).fill(' MATTE');
    await dialog(manager).getByRole('button', { name: 'Add field' }).click();
    await dialog(manager).getByText('Another option has this name.').waitFor();
    expect(await axeViolations(manager)).toEqual([]);
    await dialog(manager).getByRole('button', { name: 'Remove MATTE', exact: true }).click();
    await dialog(manager).getByRole('button', { name: 'Add field' }).click();
    await manager.getByRole('status').filter({ hasText: 'Added “Finish”.' }).waitFor();
    const [created] = await adminList(`companies/${companyId}/customFields`);
    const ids = (created?.['options'] as Array<{ id: string }>).map((o) => o.id);

    // Rename the field and an option, archive the other: same option IDs, none removed.
    await manager.getByRole('button', { name: 'Edit Finish' }).click();
    expect(await dialog(manager).getByLabel('Type', { exact: true }).isDisabled()).toBe(true);
    await dialog(manager).getByLabel('Name', { exact: true }).fill('Surface');
    await dialog(manager).getByLabel('Option 1', { exact: true }).fill('Flat');
    await dialog(manager).getByRole('button', { name: 'Archive Gloss' }).click();
    await dialog(manager).getByLabel('Option 2 (archived)', { exact: true }).waitFor();
    await dialog(manager).getByRole('button', { name: 'Save' }).click();
    await manager.getByRole('status').filter({ hasText: 'Saved “Surface”.' }).waitFor();
    await manager.getByText('Choice list · 2 options, 1 archived').waitFor();
    const [renamed] = await adminList(`companies/${companyId}/customFields`);
    expect(renamed?.['options']).toEqual([
      { id: ids[0], label: 'Flat', status: 'active' },
      { id: ids[1], label: 'Gloss', status: 'archived' },
    ]);

    // Archive the field, then restore it.
    await manager.getByRole('button', { name: 'More actions for Surface' }).click();
    await manager.getByRole('menuitem', { name: 'Archive' }).click();
    await dialog(manager).getByRole('button', { name: 'Archive' }).click();
    await manager.getByRole('status').filter({ hasText: 'Archived “Surface”.' }).waitFor();
    await manager.getByText('Archived custom fields').click();
    await manager.getByRole('button', { name: 'Restore Surface' }).click();
    await manager.getByRole('status').filter({ hasText: 'Restored “Surface”.' }).waitFor();
    await manager.getByRole('list', { name: 'Custom fields' }).getByText('Surface').waitFor();
    const [scrollWidth, clientWidth] = await pageWidths(manager);
    expect(scrollWidth).toBe(clientWidth);

    const actions = (await adminList(`companies/${companyId}/auditLog`)).map(
      (e) => e['action'] as string,
    );
    expect(actions.filter((a) => a.startsWith('custom_field.')).sort()).toEqual([
      'custom_field.archived',
      'custom_field.created',
      'custom_field.restored',
      'custom_field.updated',
    ]);
    for (const list of blocked) expect(list).toEqual([]);
  });
});
