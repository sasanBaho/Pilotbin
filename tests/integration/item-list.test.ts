import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  ITEM_PAGE_SIZE,
  itemListRequestSchema,
  MAX_ITEM_PAGES,
  type ItemListRequest,
} from '@pilotbin/shared';
import type { Firestore } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  FIRST_PAGE,
  fetchItemPage,
  type ListedItem,
} from '../../apps/web/features/items/queries/item-pages';
import { COMPANY_A, COMPANY_B, createActors, seedTenants, type Actors } from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';
import { itemId, seedItems } from '../support/items';

/**
 * The item list over the emulator (FR-INV-05, D-076), through the web's own page fetcher, as an
 * employee of the company (members read items, rules v3). The emulator does not enforce
 * indexes; the shared index test guards those.
 */
let env: RulesTestEnvironment;
let actors: Actors;
let bob: Firestore;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  await clearAuth();
  actors = await createActors();
});

afterAll(async () => {
  await env.cleanup();
});

const CAT = 'categoryAAAAAAAAAAA1';
const SUP = 'supplierAAAAAAAAAAA1';

beforeEach(async () => {
  await env.clearFirestore();
  await seedTenants(env, actors);
  // The test SDK's Firestore is the modular one at runtime; its type is the compat wrapper.
  bob = env
    .authenticatedContext(actors.bob.uid, { email_verified: true })
    .firestore() as unknown as Firestore;
});

const req = (input: Record<string, unknown> = {}) => itemListRequestSchema.parse(input);

/** Every page until the list says there is no more; at most MAX_ITEM_PAGES. */
async function allPages(request: ItemListRequest) {
  const pages: ListedItem[][] = [];
  let state = FIRST_PAGE;
  for (;;) {
    const page = await fetchItemPage(bob, COMPANY_A, request, state);
    pages.push(page.items);
    state = page.state;
    if (!page.more) break;
  }
  return pages;
}
const names = (pages: ListedItem[][]) => pages.flat().map((i) => i.item.name);

describe('the plain list', () => {
  beforeEach(async () => {
    await seedItems(env, COMPANY_A, [
      ...Array.from({ length: 60 }, (_, n) => ({
        id: itemId(`i${String(n).padStart(3, '0')}`),
        name: `Item ${String(n).padStart(3, '0')}`,
        // Many equal quantities across page boundaries: the __name__ tie-break keeps them apart.
        quantity: n % 3,
        categoryId: n % 2 === 0 ? CAT : null,
        supplierId: n % 5 === 0 ? SUP : null,
        minQuantity: n % 4 === 0 ? 1 : null,
        updatedAtMs: Date.UTC(2026, 9, 1) + (n % 7) * 1000,
      })),
      ...Array.from({ length: 5 }, (_, n) => ({
        id: itemId(`old${String(n)}`),
        name: `Old ${String(n)}`,
        status: 'archived' as const,
      })),
    ]);
    // Another company's items never appear.
    await seedItems(env, COMPANY_B, [{ id: itemId('other'), name: 'Item 000 of B' }]);
  });

  it('active items by name, 25 a page, no repeats or gaps; archived left out', async () => {
    const pages = await allPages(req());
    expect(pages.map((p) => p.length)).toEqual([25, 25, 10]);
    const list = names(pages);
    expect(list).toEqual([...list].sort());
    expect(new Set(list).size).toBe(60);
    expect(list.some((n) => n.startsWith('Old'))).toBe(false);
  });

  it('archived items only on request', async () => {
    expect(names(await allPages(req({ status: 'archived' })))).toEqual([
      'Old 0',
      'Old 1',
      'Old 2',
      'Old 3',
      'Old 4',
    ]);
  });

  it.each(['quantity', 'updated'] as const)(
    'sorted by %s: in order, ties split across pages without repeats or gaps',
    async (sort) => {
      const list = (await allPages(req({ sort }))).flat();
      expect(new Set(list.map((i) => i.id)).size).toBe(60);
      const keys = list.map((i) =>
        sort === 'quantity' ? i.item.quantity : -i.item.updatedAt.toMillis(),
      );
      expect(keys).toEqual([...keys].sort((a, b) => a - b));
    },
  );

  it('one facet plus low stock', async () => {
    const cat = (await allPages(req({ facet: { field: 'categoryId', id: CAT } }))).flat();
    expect(cat).toHaveLength(30);
    expect(cat.every((i) => i.item.categoryId === CAT)).toBe(true);
    const low = (
      await allPages(req({ facet: { field: 'categoryId', id: CAT }, lowStockOnly: true }))
    ).flat();
    expect(low.length).toBeGreaterThan(0);
    expect(low.every((i) => i.item.categoryId === CAT && i.item.lowStock)).toBe(true);
    const sup = (await allPages(req({ facet: { field: 'supplierId', id: SUP } }))).flat();
    expect(sup).toHaveLength(12);
  });
});

describe('search (D-013, D-214)', () => {
  beforeEach(async () => {
    await seedItems(env, COMPANY_A, [
      { id: itemId('a1'), name: 'Paint roller', sku: 'RL-9' },
      { id: itemId('a2'), name: 'paint 🎨 set', sku: 'PS-1' },
      { id: itemId('a3'), name: 'Primer', sku: 'PAINT-01' },
      { id: itemId('a4'), name: 'Paint thinner', sku: 'paint-02' },
      { id: itemId('a5'), name: '50% off tape' },
      { id: itemId('a6'), name: '50 mm brush' },
      { id: itemId('a7'), name: 'a*b connector' },
      { id: itemId('a8'), name: 'ab connector' },
      { id: itemId('a9'), name: 'Painted sign', status: 'archived' },
      { id: itemId('b1'), name: 'Exterior primer gray 1 L' },
      { id: itemId('b2'), name: 'Exterior primer gray 2 L' },
    ]);
  });

  it('name or SKU prefix, ignoring case and spacing; an item matching both appears once', async () => {
    const found = names(await allPages(req({ search: '  PAINT ' })));
    // Name matches in key order (UTF-8 bytes: the emoji sorts last), then SKU-only matches.
    expect(found).toEqual(['Paint roller', 'Paint thinner', 'paint 🎨 set', 'Primer']);
  });

  it('the start of any word of the name, never the middle of one (D-214)', async () => {
    expect(names(await allPages(req({ search: 'Roller' })))).toEqual(['Paint roller']);
    expect(names(await allPages(req({ search: 'connector' })))).toEqual([
      'a*b connector',
      'ab connector',
    ]);
    // After punctuation a word starts too: "b" in "a*b", not in "ab".
    expect(names(await allPages(req({ search: 'b conn' })))).toEqual(['a*b connector']);
    expect(names(await allPages(req({ search: 'oller' })))).toEqual([]);
  });

  it('a search longer than the stored keys still matches all of it (D-214)', async () => {
    expect(names(await allPages(req({ search: 'primer gray 2' })))).toEqual([
      'Exterior primer gray 2 L',
    ]);
    // 24 characters: looked up by its first 20, both found, only "1 L" kept.
    expect(names(await allPages(req({ search: 'Exterior primer gray 1 L' })))).toEqual([
      'Exterior primer gray 1 L',
    ]);
  });

  it('% and * are plain text', async () => {
    expect(names(await allPages(req({ search: '50%' })))).toEqual(['50% off tape']);
    expect(names(await allPages(req({ search: '50' })))).toEqual(['50 mm brush', '50% off tape']);
    expect(names(await allPages(req({ search: 'a*' })))).toEqual(['a*b connector']);
  });

  it('archived matches only on request; empty search is the list; a too-long one finds nothing', async () => {
    expect(names(await allPages(req({ search: 'painted', status: 'archived' })))).toEqual([
      'Painted sign',
    ]);
    expect(names(await allPages(req({ search: '   ' })))).toHaveLength(10);
    const long = await fetchItemPage(bob, COMPANY_A, req({ search: 'p'.repeat(200) }), FIRST_PAGE);
    expect(long).toMatchObject({ items: [], more: false });
  });
});

describe('the per-screen cap', () => {
  it(`stops after ${String(MAX_ITEM_PAGES)} pages (${String(MAX_ITEM_PAGES * ITEM_PAGE_SIZE)} items)`, async () => {
    await seedItems(
      env,
      COMPANY_A,
      Array.from({ length: MAX_ITEM_PAGES * ITEM_PAGE_SIZE + 10 }, (_, n) => ({
        id: itemId(`c${String(n).padStart(4, '0')}`),
        name: `Cap ${String(n).padStart(4, '0')}`,
      })),
    );
    let state = FIRST_PAGE;
    const pages: ListedItem[][] = [];
    for (let n = 0; n < MAX_ITEM_PAGES; n += 1) {
      const page = await fetchItemPage(bob, COMPANY_A, req(), state);
      pages.push(page.items);
      state = page.state;
      expect(page.more).toBe(n < MAX_ITEM_PAGES - 1);
    }
    expect(pages.flat()).toHaveLength(MAX_ITEM_PAGES * ITEM_PAGE_SIZE);
    // Asking past the cap reads nothing more, though 10 items are left.
    expect(await fetchItemPage(bob, COMPANY_A, req(), state)).toMatchObject({
      items: [],
      more: false,
    });
  });
});
