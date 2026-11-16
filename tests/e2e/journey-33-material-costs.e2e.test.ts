import { mkdirSync } from 'node:fs';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  currencySchema,
  formatMoney,
  lastMonths,
  planItemAnalytics,
  stockMovementDocSchema,
  usageMonthKey,
  type BackfillCostEntry,
  type BackfillMovement,
  type Currency,
} from '@pilotbin/shared';
import { doc, getDoc, setDoc, Timestamp } from 'firebase/firestore';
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
  managerWithCompany,
  pageWidths,
  reviewShot,
  settleAnimations,
} from './support/journey';
import { serveStaticSite } from './support/static-site';

/**
 * E2E journey 33: Material costs and Top items by cost on Home (D-195 v1), at 390 px (touch) and
 * 1280 px, light and dark. Stock changes over the two months before this one (one corrected a
 * month later, which counts in its original's month), priced at the cost then; one item without a
 * unit cost. Their cost and month documents are built by the backfill's own plan, then a live
 * change on an item page adds this month's. Checked: the default month and its total, the change
 * from the month before, the chart's accessible totals, the table, another month, the partial note
 * with Add unit costs, the top items, reduced motion, no sideways scroll and no axe violation.
 */
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false },
} as const;
const INK = 'costInkAAAAAAAAAAAA1';
const PAPER = 'costPaperAAAAAAAAAA1';
const TAPE = 'costTapeAAAAAAAAAAA1';
const GLUE = 'costGlueAAAAAAAAAAA1';
const COSTS: Record<string, number | null> = {
  [INK]: 1250,
  [PAPER]: 500,
  [TAPE]: 200,
  [GLUE]: null,
};
const NAMES: Record<string, string> = {
  [INK]: 'Cyan ink',
  [PAPER]: 'A4 paper',
  [TAPE]: 'Packing tape',
  [GLUE]: 'Glue sticks',
};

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

/** "October", "October 2026": as the page writes them. */
const monthName = (month: string, year = false) =>
  new Intl.DateTimeFormat('en-CA', {
    month: 'long',
    ...(year ? { year: 'numeric' } : {}),
    timeZone: 'UTC',
  }).format(new Date(`${month}-15T12:00:00Z`));
/** Noon on a day of a month, in UTC: the same day in every zone a test company uses. */
const dayOf = (month: string, day: number) =>
  Date.parse(`${month}-${String(day).padStart(2, '0')}T16:00:00Z`);

/**
 * The two months before this one: used, received and one correction, written as movements; then
 * the cost and month documents the backfill's plan gives for them (D-195 commit 3).
 */
async function seed(companyId: string, managerUid: string, earlier: string, last: string) {
  const base = `companies/${companyId}`;
  let company: { timezone?: unknown; settings?: { currency?: unknown } } = {};
  await asAdmin(env, async (db) => {
    company = (await getDoc(doc(db, base))).data() as typeof company;
  });
  const timeZone = typeof company.timezone === 'string' ? company.timezone : 'UTC';
  const currency: Currency = currencySchema.catch('USD').parse(company.settings?.currency);

  const movements = new Map<string, Array<{ id: string; data: Record<string, unknown> }>>();
  let n = 0;
  const move = (
    itemId: string,
    delta: number,
    createdAtMs: number,
    correction?: { of: string; atMs: number },
  ) => {
    n += 1;
    const id = `mv_cost${String(n).padStart(4, '0')}`;
    // A change: a decrease is used, an increase received. A correction of a use: the difference
    // in used ("used 5, it was 3": delta +2, used −2), at its original's time.
    const used = correction === undefined ? Math.max(0, -delta) : -delta;
    const received = correction === undefined ? Math.max(0, delta) : 0;
    const data = stockMovementDocSchema.parse({
      itemId,
      itemName: NAMES[itemId],
      unit: 'each',
      previousQuantity: 100,
      newQuantity: 100 + delta,
      delta,
      source:
        correction === undefined
          ? { type: 'manual' }
          : { type: 'correction', refId: correction.of },
      ...(correction === undefined ? { mode: 'delta' } : { correctsMovementId: correction.of }),
      performedBy: managerUid,
      performedByName: 'Morgan Manager',
      requestId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
      ...(correction === undefined ? {} : { note: 'Recounted the shelf' }),
      usage: {
        at: Timestamp.fromMillis(correction?.atMs ?? createdAtMs),
        used,
        received,
        countedLower: 0,
        countedHigher: 0,
      },
      createdAt: Timestamp.fromMillis(createdAtMs),
    });
    movements.set(itemId, [...(movements.get(itemId) ?? []), { id, data }]);
    return id;
  };

  // The earlier month: ink 4 and 5 (the 5 corrected to 3 next month), paper 10.
  move(INK, -4, dayOf(earlier, 10));
  const counted = move(INK, -5, dayOf(earlier, 12));
  move(PAPER, -10, dayOf(earlier, 10));
  // Last month: ink 2, paper 4, tape 9, glue 3 (no unit cost); the ink correction ("it was 3",
  // so 2 fewer used), made last month, counts in the earlier month.
  move(INK, -2, dayOf(last, 8));
  move(INK, 2, dayOf(last, 3), { of: counted, atMs: dayOf(earlier, 12) });
  move(PAPER, -4, dayOf(last, 8));
  move(TAPE, -9, dayOf(last, 8));
  move(GLUE, -3, dayOf(last, 8));

  const since = dayOf(earlier, 1);
  await asAdmin(env, async (db) => {
    for (const itemId of Object.keys(NAMES)) {
      await setDoc(doc(db, `${base}/items/${itemId}`), {
        ...itemDoc({ name: NAMES[itemId] ?? '', quantity: 100 }),
        usageFrom: Timestamp.fromMillis(since),
      });
      const cost = COSTS[itemId];
      const history: BackfillCostEntry[] = [];
      if (cost !== null && cost !== undefined) {
        await setDoc(doc(db, `${base}/itemCosts/${itemId}`), {
          unitCostMinor: cost,
          updatedAt: Timestamp.fromMillis(since),
          updatedBy: managerUid,
          version: 1,
        });
        await setDoc(doc(db, `${base}/itemCosts/${itemId}/costHistory/0001`), {
          unitCostMinor: cost,
          currency,
          at: Timestamp.fromMillis(since),
          by: managerUid,
        });
        history.push({ unitCostMinor: cost, currency, atMs: since });
      }
      const mine = movements.get(itemId) ?? [];
      for (const { id, data } of mine) await setDoc(doc(db, `${base}/stockMovements/${id}`), data);
      const planned: BackfillMovement[] = mine.map(({ id, data }) => {
        const usage = data['usage'] as { at: Timestamp; used: number; received: number };
        const source = data['source'] as { type: string };
        return {
          id,
          unit: 'each',
          sourceType: source.type,
          correctsMovementId: data['correctsMovementId'] as string | undefined,
          usage: { atMs: usage.at.toMillis(), used: usage.used, received: usage.received },
          createdAtMs: (data['createdAt'] as Timestamp).toMillis(),
        };
      });
      const plan = planItemAnalytics(itemId, planned, history, timeZone, currency);
      for (const [movementId, cost] of plan.costs) {
        const { atMs, ...rest } = cost;
        await setDoc(doc(db, `${base}/movementCosts/${movementId}`), {
          ...rest,
          at: Timestamp.fromMillis(atMs),
        });
      }
      for (const [monthId, fields] of plan.months) {
        await setDoc(doc(db, `${base}/usageMonths/${monthId}`), {
          ...fields,
          updatedAt: Timestamp.now(),
        });
      }
    }
  });
  return currency;
}

describe.each(Object.entries(DEVICES))(
  'journey 33 (material costs, D-195) at %s',
  (name, device) => {
    const contexts: BrowserContext[] = [];
    const pages: Page[] = [];
    let blocked: string[][] = [];
    const width = name === 'phone' ? '390' : '1280';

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

    const tap = async (target: Locator) => {
      if (name === 'phone') await target.tap();
      else await target.click();
    };

    async function checkAndShoot(page: Page, label: string) {
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme });
        await settleAnimations(page);
        const [scrollWidth, clientWidth] = await pageWidths(page);
        expect(scrollWidth, label).toBe(clientWidth);
        expect(await axeViolations(page), label).toEqual([]);
        await reviewShot(page, `costs-${label}-${width}-${colorScheme}`);
      }
      await page.emulateMedia({ colorScheme: 'light' });
    }

    it('the month, its change, the chart and table, the partial note, top items, a live change', async () => {
      const context = await browser.newContext(device);
      blocked.push(await guardNetwork(context));
      contexts.push(context);
      const manager = await context.newPage();
      pages.push(manager);
      const { uid, companyId } = await managerWithCompany(
        manager,
        site.url,
        `costs-${name}@example.com`,
        'Harbour Lights',
      );
      const current = usageMonthKey(Date.now(), 'UTC');
      const [earlier = '', last = ''] = lastMonths(current, 3);
      const currency = await seed(companyId, uid, earlier, last);
      const money = (minor: number) => formatMoney(minor, currency);
      const dashboard = `${site.url}/c/dashboard/?company=${companyId}`;

      await manager.goto(dashboard);
      const costs = manager.getByRole('region', { name: 'Material costs' });
      // Last month: ink 2 × 12.50, paper 4 × 5.00, tape 9 × 2.00 = 63.00; glue has no cost.
      // The total, with its month for screen readers ("$63.00 in October 2026").
      await costs.getByText(`${money(6300)} in ${monthName(last, true)}`).waitFor();
      expect(await costs.getByRole('combobox', { name: 'Month' }).inputValue()).toBe(last);
      // The earlier month: ink (4 + 5 − 2) × 12.50 + paper 10 × 5.00 = 137.50. −54.2% → −54%.
      await costs.getByText(`−54% vs ${monthName(earlier)} (${money(13_750)})`).waitFor();
      const label = (await costs.getByRole('img').getAttribute('aria-label')) ?? '';
      expect(label).toContain(`${monthName(last, true)}: ${money(6300)}`);
      expect(label).toContain(`${monthName(earlier, true)}: ${money(13_750)}`);
      expect(label).toContain(`${monthName(current, true)} (in progress): ${money(0)}`);
      await costs
        .getByText(
          `1 of 4 items used in ${monthName(last)} has no unit cost, so these totals are partial.`,
          { exact: false },
        )
        .waitFor();

      const top = manager.getByRole('region', { name: 'Top items by cost' });
      await top.getByText(`${monthName(last, true)} · 3 of 4 priced items`).waitFor();
      expect(
        (await top.getByRole('listitem').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()),
      ).toEqual([
        `Cyan ink 2 each ${money(2500)}`,
        `A4 paper 4 each ${money(2000)}`,
        `Packing tape 9 each ${money(1800)}`,
      ]);
      await checkAndShoot(manager, 'last-month');

      // Reduced motion: the bars don't animate at all.
      await manager.emulateMedia({ reducedMotion: 'reduce' });
      const animation = await costs.locator(`[data-month="${last}"]`).evaluate((el): string => {
        const scope = globalThis as unknown as {
          getComputedStyle: (e: unknown) => { animationName: string };
        };
        return scope.getComputedStyle(el).animationName;
      });
      expect(animation).toBe('none');
      await manager.emulateMedia({ reducedMotion: 'no-preference' });

      // Add unit costs: last month's item without a cost, to its edit page.
      await tap(costs.getByRole('button', { name: 'Add unit costs' }));
      const glue = costs.getByRole('link', { name: /Glue sticks/ });
      await glue.waitFor();
      expect(await glue.getAttribute('href')).toContain(`/c/items/edit/?item=${GLUE}&`);
      await checkAndShoot(manager, 'add-unit-costs');

      // The table, then the earlier month: its total and its top items (the correction's month).
      await tap(costs.getByRole('button', { name: 'Table' }));
      const table = costs.getByRole('table');
      await table.getByRole('row', { name: new RegExp(`^${monthName(last, true)}`) }).waitFor();
      expect(await table.getByRole('row').count()).toBe(13);
      await checkAndShoot(manager, 'table');
      await tap(costs.getByRole('button', { name: 'Chart' }));
      await costs.getByRole('combobox', { name: 'Month' }).selectOption(earlier);
      await costs.getByText(`${money(13_750)} in ${monthName(earlier, true)}`).waitFor();
      await top.getByText(`${monthName(earlier, true)} · 2 of 2 priced items`).waitFor();
      expect(
        (await top.getByRole('listitem').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()),
      ).toEqual([`Cyan ink 7 each ${money(8750)}`, `A4 paper 10 each ${money(5000)}`]);

      // A live change this month, on the paper's page: 1 used at 5.00 counts in this month.
      await manager.goto(`${site.url}/c/items/item/?item=${PAPER}&company=${companyId}`);
      await tap(manager.getByRole('button', { name: 'Update', exact: true }));
      const dialog = manager.getByRole('dialog', { name: 'Update stock' });
      await tap(dialog.getByRole('button', { name: 'One less' }));
      await tap(dialog.getByRole('button', { name: 'Save' }));
      await manager.getByRole('status').filter({ hasText: 'Now 99 each' }).waitFor();
      await manager.goto(dashboard);
      await costs.getByRole('img').waitFor();
      expect(await costs.getByRole('img').getAttribute('aria-label')).toContain(
        `${monthName(current, true)} (in progress): ${money(500)}`,
      );

      for (const list of blocked) expect(list).toEqual([]);
    }, 300_000);
  },
);
