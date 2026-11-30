import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

/** Item callables (D-072, D-075) against the in-memory Firestore and the real audit writer. */
const store = vi.hoisted((): FakeStore => ({
  docs: new Map(),
  committed: [],
  attempts: 0,
  reads: [],
  autoId: 0,
}));
vi.mock('../../../core/admin', async () => {
  const kit = await import('../../../core/fake-firestore.testkit');
  return kit.fakeAdmin(store);
});

import { fixedClock, nameWords } from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';

import { writeAudit } from '../../../core/audit';
import type { CompanyContext } from '../../../core/company-context';
import { deriveRequestDocId } from '../../../core/derived-id';
import { AppError } from '../../../core/errors';
import { guardId } from '../../../core/uniqueness';
import { createItem, setItemStatus, updateItem } from './items';
import { adjustStock } from './stock';

const CID = '0123456789abcdef0123456789abcdef';
const NOW = new Date('2026-10-22T12:00:00Z');
const ts = (ms: number) => Timestamp.fromMillis(ms);
const alice = {
  companyId: CID,
  uid: 'alice',
  role: 'manager',
  capability: 'manage_catalog',
  displayName: 'Alice Manager',
} as unknown as CompanyContext;
const deps = { clock: fixedClock(NOW), writeAudit };
const REQ = '00000000-0000-4000-8000-000000000001';
const SERVER_REQ = '00000000-0000-4000-8000-0000000000aa';
const base = `companies/${CID}`;
const CAT = 'categoryAAAAAAAAAAA1';
const FIELD = 'finishAAAAAAAAAAAAA1';

const units = (n = 8) =>
  [
    ['each', 0],
    ['pair', 0],
    ['box', 0],
    ['pack', 0],
    ['case', 0],
    ['roll', 0],
    ['kg', 3],
    ['litre', 2],
  ]
    .concat(Array.from({ length: Math.max(0, n - 8) }, (_, i) => [`unit ${String(i)}`, 0]))
    .slice(0, n)
    .map(([label, precision]) => ({ label, precision }));

function seed({ maxItems = 500, itemCount = 0, unitCount = 8 } = {}) {
  store.docs.clear();
  store.committed.length = 0;
  store.beforeCommit = undefined;
  for (const uid of ['alice', 'bob']) {
    store.docs.set(`${base}/members/${uid}`, {
      uid,
      role: 'manager',
      status: 'active',
      displayName: uid,
    });
  }
  store.docs.set(`${base}/billing/subscription`, {
    status: 'trialing',
    trialStartedAt: ts(NOW.getTime() - 1000),
    trialEndsAt: ts(NOW.getTime() + 60_000),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(0),
    version: 1,
  });
  store.docs.set('plans/trial', {
    name: 'Trial',
    active: true,
    sortOrder: 0,
    limits: {
      maxItems,
      maxMembers: 25,
      maxImportRows: 5000,
      maxImportFileMb: 5,
      maxStorageMb: 1024,
      maxCustomFields: 25,
    },
    features: {},
    updatedAt: ts(0),
    updatedBy: 'seed-config',
  });
  store.docs.set(`${base}/meta/usage`, {
    activeMemberCount: 1,
    pendingInviteCount: 0,
    itemCount,
    storageBytes: 0,
  });
  store.docs.set(base, {
    name: 'Maple Hardware',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts(0),
    settings: {
      units: units(unitCount),
      allowNegativeStock: false,
      followUp: { minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 5 },
      lowStock: { digest: false },
      notificationDefaults: {},
    },
    createdAt: ts(0),
    createdBy: 'alice',
    updatedAt: ts(0),
    version: 3,
  });
  store.docs.set(`${base}/categories/${CAT}`, {
    name: 'Paint',
    nameLower: 'paint',
    status: 'active',
    createdAt: ts(0),
    createdBy: 'alice',
    updatedAt: ts(0),
    version: 1,
  });
  store.docs.set(`${base}/customFields/${FIELD}`, {
    label: 'Finish',
    type: 'select',
    options: [
      { id: 'optMatte', label: 'Matte', status: 'active' },
      { id: 'optGloss', label: 'Gloss', status: 'archived' },
    ],
    required: false,
    order: 0,
    status: 'active',
    createdAt: ts(0),
    createdBy: 'alice',
    updatedAt: ts(0),
    version: 1,
  });
}

const newItem = (extra: Record<string, unknown> = {}) => ({
  name: 'Exterior primer',
  categoryId: CAT,
  supplierId: null,
  locationId: null,
  unit: { label: 'litre' },
  precision: 2,
  quantity: 3.25,
  minQuantity: 4,
  custom: {},
  ...extra,
});
const create = (extra: Record<string, unknown> = {}, requestId = REQ, context = alice) =>
  createItem(context, { companyId: CID, requestId, item: newItem(extra) }, SERVER_REQ, deps);
const update = (
  id: string,
  changes: Record<string, unknown>,
  expectedVersion = 1,
  confirmUnitChange?: true,
) =>
  updateItem(
    alice,
    {
      companyId: CID,
      id,
      expectedVersion,
      changes,
      ...(confirmUnitChange ? { confirmUnitChange } : {}),
    },
    SERVER_REQ,
    deps,
  );
const setStatus = (id: string, status: 'active' | 'archived') =>
  setItemStatus(alice, { companyId: CID, id }, status, SERVER_REQ, deps);
const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
};
const item = (id: string) => store.docs.get(`${base}/items/${id}`);
const itemCount = () => store.docs.get(`${base}/meta/usage`)?.['itemCount'];
const audits = () =>
  [...store.docs.entries()]
    .filter(([path]) => path.startsWith(`${base}/auditLog/`))
    .map(([, data]) => data);
const movements = () =>
  [...store.docs.entries()].filter(([path]) => path.startsWith(`${base}/stockMovements/`));

beforeEach(() => {
  seed();
});

describe('createItem', () => {
  it('one transaction: the item, its initial movement, itemCount + 1 and the audit entry', async () => {
    const { id, created } = await create({ sku: 'PR-100' });
    expect(created).toBe(true);
    expect(id).toBe(deriveRequestDocId(alice, 'item', REQ));
    expect(item(id)).toMatchObject({
      name: 'Exterior primer',
      nameLower: 'exterior primer',
      nameWords: nameWords('Exterior primer'),
      sku: 'PR-100',
      skuLower: 'pr-100',
      unit: 'litre',
      quantity: 3.25,
      lowStock: true,
      status: 'active',
      procurement: { state: 'none' },
      createdByName: 'Alice Manager',
      version: 1,
    });
    expect(movements()).toEqual([
      [
        `${base}/stockMovements/init_${id}`,
        {
          itemId: id,
          itemName: 'Exterior primer',
          unit: 'litre',
          previousQuantity: 0,
          newQuantity: 3.25,
          delta: 3.25,
          source: { type: 'initial' },
          performedBy: 'alice',
          performedByName: 'Alice Manager',
          requestId: REQ,
          // The starting quantity counts in neither total; all four amounts, as zeros (D-101).
          usage: {
            at: Timestamp.fromDate(NOW),
            used: 0,
            received: 0,
            countedLower: 0,
            countedHigher: 0,
          },
          createdAt: Timestamp.fromDate(NOW),
        },
      ],
    ]);
    expect(item(id)?.['usageFrom']).toEqual(Timestamp.fromDate(NOW));
    expect(itemCount()).toBe(1);
    expect(store.docs.get(`${base}/uniq/${guardId('sku', 'PR-100')}`)).toMatchObject({ refId: id });
    expect(audits()).toEqual([
      expect.objectContaining({
        action: 'item.created',
        metadata: { name: 'Exterior primer', sku: 'PR-100', unit: 'litre', quantity: 3.25 },
      }),
    ]);
  });

  it('an initial movement is written at quantity 0 too', async () => {
    const { id } = await create({ quantity: 0, minQuantity: null });
    expect(movements().map(([, m]) => m['newQuantity'])).toEqual([0]);
    expect(item(id)).toMatchObject({ lowStock: false });
  });

  it("the same person's retry returns the first item; another person's same requestId is another item", async () => {
    const first = await create();
    const writes = store.committed.length;
    expect(await create()).toEqual({ id: first.id, created: false });
    expect(store.committed).toHaveLength(writes);
    const bob = { ...alice, uid: 'bob', displayName: 'bob' } as CompanyContext;
    const other = await create({}, REQ, bob);
    expect(other.created).toBe(true);
    expect(other.id).not.toBe(first.id);
    expect(item(first.id)).toMatchObject({ createdBy: 'alice' });
    expect(itemCount()).toBe(2);
  });

  it('at maxItems the create is refused and nothing is written', async () => {
    seed({ maxItems: 1, itemCount: 1 });
    expect(await code(create())).toBe('PLAN_LIMIT_EXCEEDED');
    expect(store.committed).toEqual([]);
  });

  it('a missing or malformed counter fails closed', async () => {
    store.docs.delete(`${base}/meta/usage`);
    expect(await code(create())).toBe('INTERNAL');
    store.docs.set(`${base}/meta/usage`, { itemCount: 'many' });
    expect(await code(create())).toBe('INTERNAL');
    expect(store.committed).toEqual([]);
  });

  it('SKUs are unique ignoring case; an archived item keeps its SKU', async () => {
    const { id } = await create({ sku: 'PR-100' });
    expect(await code(create({ sku: ' pr-100 ' }, REQ.replace('1', '2')))).toBe('SKU_TAKEN');
    await setStatus(id, 'archived');
    expect(await code(create({ sku: 'PR-100' }, REQ.replace('1', '3')))).toBe('SKU_TAKEN_ARCHIVED');
  });

  it('a picked category must exist and be active', async () => {
    expect(await code(create({ categoryId: 'nopeAAAAAAAAAAAAAAA1' }))).toBe('ENTRY_NOT_FOUND');
    store.docs.set(`${base}/categories/${CAT}`, {
      ...store.docs.get(`${base}/categories/${CAT}`),
      status: 'archived',
    });
    expect(await code(create())).toBe('ENTRY_ARCHIVED');
  });

  it('custom values: an archived option or an unknown field is refused', async () => {
    expect(await code(create({ custom: { [FIELD]: 'optGloss' } }))).toBe('INVALID_INPUT');
    expect(await code(create({ custom: { nopeAAAAAAAAAAAAAAA1: 'x' } }))).toBe('INVALID_INPUT');
    expect(await code(create({ custom: { [FIELD]: 'optMatte' } }))).toBe('ok');
  });

  it('quantities must fit the precision', async () => {
    expect(await code(create({ quantity: 3.255 }))).toBe('INVALID_INPUT');
  });
});

describe('units (FR-INV-03a, D-049, D-071)', () => {
  const company = () => store.docs.get(base) as { settings: { units: unknown[] }; version: number };

  it('"Other" adds the unit to the list, only that field, without bumping the company version', async () => {
    const { id } = await create({
      unit: { other: { label: 'crate', precision: 0 } },
      precision: 0,
      quantity: 2,
      minQuantity: null,
    });
    expect(item(id)).toMatchObject({ unit: 'crate' });
    expect(company().settings.units).toHaveLength(9);
    expect(company().settings.units.at(-1)).toEqual({ label: 'crate', precision: 0 });
    expect(company().version).toBe(3);
    const write = store.committed.find((w) => w.path === base);
    expect(Object.keys(write?.data ?? {})).toEqual(['settings.units']);
  });

  it('"Other" matching an existing unit ignoring case uses it, and adds nothing', async () => {
    const { id } = await create({ unit: { other: { label: 'LITRE', precision: 0 } } });
    expect(item(id)).toMatchObject({ unit: 'litre' });
    expect(company().settings.units).toHaveLength(8);
    expect(store.committed.some((w) => w.path === base)).toBe(false);
  });

  it('at 100 units a new one is refused with UNIT_LIMIT_REACHED and nothing is written', async () => {
    seed({ unitCount: 100 });
    expect(
      await code(
        create({ unit: { other: { label: 'crate', precision: 0 } }, precision: 0, quantity: 1 }),
      ),
    ).toBe('UNIT_LIMIT_REACHED');
    expect(store.committed).toEqual([]);
    // An existing one still works at the cap.
    expect(
      await code(create({ unit: { other: { label: 'Kg', precision: 3 } }, precision: 3 })),
    ).toBe('ok');
  });

  it('a label that is not in the list is INVALID_INPUT', async () => {
    expect(await code(create({ unit: { label: 'crate' } }))).toBe('INVALID_INPUT');
  });
});

describe('updateItem', () => {
  let id: string;
  beforeEach(async () => {
    ({ id } = await create({ sku: 'PR-100' }));
    store.committed.length = 0;
  });

  it('writes only what changed, never quantity, and recomputes lowStock from the stored quantity', async () => {
    expect(await update(id, { name: 'Primer', minQuantity: 2 })).toEqual({
      version: 2,
      changed: true,
    });
    const write = store.committed.find((w) => w.path === `${base}/items/${id}`);
    expect(write?.op).toBe('update');
    expect(Object.keys(write?.data ?? {}).sort()).toEqual(
      [
        'lowStock',
        'minQuantity',
        'name',
        'nameLower',
        'nameWords',
        'updatedAt',
        'updatedBy',
        'version',
      ].sort(),
    );
    // A rename writes the new name's search keys (D-214).
    expect(item(id)).toMatchObject({
      name: 'Primer',
      nameWords: nameWords('Primer'),
      minQuantity: 2,
      lowStock: false,
      quantity: 3.25,
    });
    expect(audits().at(-1)).toMatchObject({
      action: 'item.updated',
      metadata: { name: 'Primer', changedFields: 'name,minQuantity', nameFrom: 'Exterior primer' },
    });
  });

  it('a stale version is refused; no change is no write', async () => {
    expect(await code(update(id, { name: 'Primer' }, 2))).toBe('STALE_VERSION');
    expect(await update(id, { name: 'Exterior primer' }, 9)).toEqual({
      version: 1,
      changed: false,
    });
    expect(store.committed).toEqual([]);
  });

  it('a new SKU moves the guard; clearing it releases it and removes skuLower', async () => {
    await update(id, { sku: 'PR-200' });
    expect(store.docs.has(`${base}/uniq/${guardId('sku', 'PR-100')}`)).toBe(false);
    expect(store.docs.get(`${base}/uniq/${guardId('sku', 'PR-200')}`)).toMatchObject({ refId: id });
    expect(audits().at(-1)?.['metadata']).toMatchObject({ skuFrom: 'PR-100', skuTo: 'PR-200' });
    await update(id, { sku: null }, 2);
    expect(item(id)).not.toHaveProperty('sku');
    expect(item(id)).not.toHaveProperty('skuLower');
    expect(store.docs.has(`${base}/uniq/${guardId('sku', 'PR-200')}`)).toBe(false);
  });

  it('an archived item is refused with ITEM_ARCHIVED', async () => {
    await setStatus(id, 'archived');
    expect(await code(update(id, { name: 'Primer' }, 2))).toBe('ITEM_ARCHIVED');
  });

  it('archived custom-field values are kept through an edit (D-072)', async () => {
    const other = 'colourAAAAAAAAAAAAA1';
    store.docs.set(`${base}/customFields/${other}`, {
      label: 'Colour',
      type: 'text',
      required: false,
      order: 1,
      status: 'archived',
      createdAt: ts(0),
      createdBy: 'alice',
      updatedAt: ts(0),
      version: 1,
    });
    store.docs.set(`${base}/items/${id}`, { ...item(id), custom: { [other]: 'Teal' } });
    await update(id, { custom: { [FIELD]: 'optMatte' } });
    expect(item(id)?.['custom']).toEqual({ [FIELD]: 'optMatte', [other]: 'Teal' });
  });

  it('a required field: its value can’t be removed, but an item without one still saves', async () => {
    const width = 'widthAAAAAAAAAAAAAA1';
    const fieldRef = `${base}/customFields/${FIELD}`;
    store.docs.set(fieldRef, { ...store.docs.get(fieldRef), required: true });
    store.docs.set(`${base}/customFields/${width}`, {
      label: 'Width',
      type: 'number',
      required: false,
      order: 1,
      status: 'active',
      createdAt: ts(0),
      createdBy: 'alice',
      updatedAt: ts(0),
      version: 1,
    });
    // Made required after the item was created: an unrelated edit saves, nothing is filled in.
    store.docs.set(`${base}/items/${id}`, { ...item(id), custom: { [width]: 3 } });
    expect(await code(update(id, { custom: { [width]: 4 } }))).toBe('ok');
    expect(item(id)?.['custom']).toEqual({ [width]: 4 });
    expect(await code(update(id, { name: 'Primer' }, 2))).toBe('ok');
    // Filled in, then removed: refused, and nothing changes.
    expect(await code(update(id, { custom: { [FIELD]: 'optMatte' } }, 3))).toBe('ok');
    expect(await code(update(id, { custom: { [width]: 4 } }, 4))).toBe('INVALID_INPUT');
    expect(item(id)?.['custom']).toEqual({ [FIELD]: 'optMatte' });
    expect(item(id)?.['version']).toBe(4);
  });
});

describe('the order link (D-097)', () => {
  const LINK = 'https://www.amazon.ca/dp/B0SECRET1';
  const OTHER = 'https://shop.example.com/primer?ref=SECRET2';
  /** Everything written except the item itself: the address must appear nowhere else. */
  const elsewhere = () =>
    JSON.stringify(
      [...store.docs.entries()].filter(([path]) => !path.startsWith(`${base}/items/`)),
    );

  it('createItem stores it; the audit says only that there is one', async () => {
    const { id } = await create({ orderLink: LINK });
    expect(item(id)?.['orderLink']).toBe(LINK);
    expect(audits().at(-1)?.['metadata']).toEqual({
      name: 'Exterior primer',
      unit: 'litre',
      quantity: 3.25,
      orderLink: 'added',
    });
    expect(elsewhere()).not.toMatch(/SECRET|amazon/);
  });

  it('without one: no field, and nothing about it in the audit', async () => {
    const { id } = await create();
    expect(item(id)).not.toHaveProperty('orderLink');
    expect(audits().at(-1)?.['metadata']).not.toHaveProperty('orderLink');
  });

  it('updateItem adds, changes and removes it; the audit says which, never the address', async () => {
    const { id } = await create();
    await update(id, { orderLink: LINK });
    expect(item(id)?.['orderLink']).toBe(LINK);
    expect(audits().at(-1)?.['metadata']).toMatchObject({
      changedFields: 'orderLink',
      orderLink: 'added',
    });
    await update(id, { orderLink: OTHER }, 2);
    expect(item(id)?.['orderLink']).toBe(OTHER);
    expect(audits().at(-1)?.['metadata']).toMatchObject({ orderLink: 'changed' });
    await update(id, { orderLink: null }, 3);
    expect(item(id)).not.toHaveProperty('orderLink');
    expect(audits().at(-1)?.['metadata']).toMatchObject({ orderLink: 'removed' });
    expect(elsewhere()).not.toMatch(/SECRET|amazon|shop\.example/);
  });

  it('the same address again changes nothing; other edits leave it alone', async () => {
    const { id } = await create({ orderLink: LINK });
    store.committed.length = 0;
    expect(await update(id, { orderLink: LINK })).toEqual({ version: 1, changed: false });
    expect(store.committed).toEqual([]);
    await update(id, { name: 'Primer' });
    expect(item(id)?.['orderLink']).toBe(LINK);
    expect(audits().at(-1)?.['metadata']).not.toHaveProperty('orderLink');
  });
});

describe('unit change (FR-INV-09): at most two movements read', () => {
  const movement = (itemId: string, n: number, extra: Record<string, unknown>) =>
    store.docs.set(`${base}/stockMovements/m${String(n)}_${itemId}`, {
      itemId,
      itemName: 'X',
      unit: 'litre',
      previousQuantity: 0,
      newQuantity: 1,
      delta: 1,
      source: { type: 'manual' },
      mode: 'delta',
      performedBy: 'alice',
      performedByName: 'Alice',
      requestId: REQ,
      createdAt: ts(0),
      ...extra,
    });

  it('only an initial movement at quantity 0: allowed without confirming', async () => {
    const { id } = await create({ quantity: 0, minQuantity: null });
    expect(await update(id, { unit: { label: 'kg' }, precision: 3 })).toMatchObject({
      changed: true,
    });
    expect(item(id)).toMatchObject({ unit: 'kg', precision: 3 });
  });

  it('an initial movement that was not 0: confirmation needed', async () => {
    const { id } = await create();
    expect(await code(update(id, { unit: { label: 'kg' }, precision: 3 }))).toBe(
      'UNIT_CHANGE_NEEDS_CONFIRMATION',
    );
  });

  it('any later movement: confirmation needed; confirmed, it is audited', async () => {
    const { id } = await create({ quantity: 0, minQuantity: null });
    movement(id, 1, {});
    expect(await code(update(id, { unit: { label: 'kg' } }))).toBe(
      'UNIT_CHANGE_NEEDS_CONFIRMATION',
    );
    expect(await update(id, { unit: { label: 'kg' } }, 1, true)).toMatchObject({ changed: true });
    expect(audits().at(-1)?.['metadata']).toMatchObject({
      unitFrom: 'litre',
      unitTo: 'kg',
      unitChangeConfirmed: true,
    });
  });
});

describe('archive and restore', () => {
  let id: string;
  beforeEach(async () => {
    ({ id } = await create({ sku: 'PR-100' }));
  });

  it('archive takes one off itemCount and keeps the SKU guard; restore adds it back', async () => {
    expect(await setStatus(id, 'archived')).toEqual({ changed: true });
    expect(itemCount()).toBe(0);
    expect(store.docs.has(`${base}/uniq/${guardId('sku', 'PR-100')}`)).toBe(true);
    expect(await setStatus(id, 'archived')).toEqual({ changed: false });
    expect(itemCount()).toBe(0);
    expect(await setStatus(id, 'active')).toEqual({ changed: true });
    expect(itemCount()).toBe(1);
  });

  it('itemCount never goes below 0: INTERNAL, nothing written', async () => {
    store.docs.set(`${base}/meta/usage`, {
      ...store.docs.get(`${base}/meta/usage`),
      itemCount: 0,
    });
    store.committed.length = 0;
    // Refused by the explicit floor before any write is queued, not only by writeUsage.
    await expect(setStatus(id, 'archived')).rejects.toMatchObject({
      code: 'INTERNAL',
      reason: 'item_count_underflow',
    });
    expect(store.committed).toEqual([]);
    expect(item(id)).toMatchObject({ status: 'active' });
  });

  it('restore is refused at maxItems', async () => {
    await setStatus(id, 'archived');
    const archived = item(id);
    seed({ maxItems: 1, itemCount: 1 });
    store.docs.set(`${base}/items/${id}`, { ...archived });
    expect(await code(setStatus(id, 'active'))).toBe('PLAN_LIMIT_EXCEEDED');
  });

  it('restore recreates a lost SKU guard only if no other item holds the SKU', async () => {
    await setStatus(id, 'archived');
    store.docs.delete(`${base}/uniq/${guardId('sku', 'PR-100')}`);
    expect(await setStatus(id, 'active')).toEqual({ changed: true });
    expect(store.docs.get(`${base}/uniq/${guardId('sku', 'PR-100')}`)).toMatchObject({ refId: id });

    await setStatus(id, 'archived');
    const other = 'otherItemAAAAAAAAAA1';
    store.docs.set(`${base}/items/${other}`, { ...item(id), status: 'archived' });
    store.docs.set(`${base}/uniq/${guardId('sku', 'PR-100')}`, {
      kind: 'sku',
      refId: other,
      createdAt: ts(0),
    });
    // Held by another item, archived or not: SKU_TAKEN, nothing written.
    store.committed.length = 0;
    expect(await code(setStatus(id, 'active'))).toBe('SKU_TAKEN');
    store.docs.set(`${base}/items/${other}`, { ...item(other), status: 'active' });
    expect(await code(setStatus(id, 'active'))).toBe('SKU_TAKEN');
    expect(store.committed).toEqual([]);
  });

  it('audit entries name the item and SKU only', async () => {
    await setStatus(id, 'archived');
    expect(audits().at(-1)).toMatchObject({
      action: 'item.archived',
      metadata: { name: 'Exterior primer', sku: 'PR-100' },
    });
  });
});

describe('employees create items (D-077)', () => {
  const bob = {
    companyId: CID,
    uid: 'bob',
    role: 'employee',
    capability: 'create_items',
    displayName: 'Bob Employee',
  } as unknown as CompanyContext;
  beforeEach(() => {
    store.docs.set(`${base}/members/bob`, {
      uid: 'bob',
      role: 'employee',
      status: 'active',
      displayName: 'Bob Employee',
    });
  });
  const asBob = (extra: Record<string, unknown>) =>
    createItem(bob, { companyId: CID, requestId: REQ, item: newItem(extra) }, SERVER_REQ, deps);

  it('without stock levels: created, attributed to the employee', async () => {
    const { id, created } = await asBob({ minQuantity: null });
    expect(created).toBe(true);
    expect(item(id)).toMatchObject({ createdBy: 'bob', minQuantity: null, lowStock: false });
    expect(audits()).toEqual([
      expect.objectContaining({ action: 'item.created', actorUid: 'bob' }),
    ]);
  });

  it('with a minimum too (D-131): stored as given', async () => {
    const { id, created } = await asBob({ minQuantity: 4 });
    expect(created).toBe(true);
    expect(item(id)).toMatchObject({ createdBy: 'bob', minQuantity: 4 });
  });

  it('a unit added through "Other" gets its own audit entry naming who added it', async () => {
    await asBob({
      minQuantity: null,
      unit: { other: { label: 'crate', precision: 0 } },
      precision: 0,
      quantity: 2,
    });
    expect(audits()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'unit.added',
          actorUid: 'bob',
          actorName: 'Bob Employee',
          metadata: { unit: 'crate', precision: 0 },
        }),
      ]),
    );
  });
});

describe('employee switches (D-135)', () => {
  const employee = (capability: string) =>
    ({
      companyId: CID,
      uid: 'bob',
      role: 'employee',
      capability,
      displayName: 'Bob Employee',
    }) as unknown as CompanyContext;
  const setSwitches = (employees: Record<string, boolean>) => {
    const company = store.docs.get(base) as { settings: Record<string, unknown> };
    company.settings = { ...company.settings, employees };
  };
  const asBobCreate = (extra: Record<string, unknown>) =>
    createItem(
      employee('create_items'),
      { companyId: CID, requestId: REQ, item: newItem(extra) },
      SERVER_REQ,
      deps,
    );
  const asBobUpdate = (id: string, changes: Record<string, unknown>, expectedVersion = 1) =>
    updateItem(
      employee('edit_item_details'),
      { companyId: CID, id, expectedVersion, changes },
      SERVER_REQ,
      deps,
    );

  beforeEach(() => {
    store.docs.set(`${base}/members/bob`, {
      uid: 'bob',
      role: 'employee',
      status: 'active',
      displayName: 'Bob Employee',
    });
  });

  describe('createItem', () => {
    it('"Add items" off: refused, nothing written', async () => {
      setSwitches({ addItems: false });
      expect(await code(asBobCreate({ minQuantity: null }))).toBe('PERMISSION_DENIED');
      expect(store.committed).toEqual([]);
    });

    it('"Set low-stock levels" off: levels refused, nothing written; without levels it saves', async () => {
      setSwitches({ setStockLevels: false });
      expect(await code(asBobCreate({ minQuantity: 4 }))).toBe('STOCK_LEVELS_MANAGERS_ONLY');
      expect(store.committed).toEqual([]);
      const { created } = await asBobCreate({ minQuantity: null });
      expect(created).toBe(true);
    });

    it('a manager sets levels with every switch off', async () => {
      setSwitches({ addItems: false, setStockLevels: false });
      const { id } = await create({ minQuantity: 4 });
      expect(item(id)).toMatchObject({ minQuantity: 4 });
    });
  });

  describe('updateItem: "Edit item details"', () => {
    let id: string;
    beforeEach(async () => {
      ({ id } = await create({ sku: 'PR-100' }));
      store.committed.length = 0;
    });

    it('off by default: an employee is refused, nothing written', async () => {
      expect(await code(asBobUpdate(id, { name: 'Primer' }))).toBe('PERMISSION_DENIED');
      expect(store.committed).toEqual([]);
    });

    it('on: details save with the version check and an audit entry naming the employee', async () => {
      setSwitches({ editItems: true });
      expect(
        await asBobUpdate(id, {
          name: 'Primer',
          sku: 'PR-200',
          description: 'Two coats',
          orderLink: 'https://example.com/primer',
          categoryId: null,
        }),
      ).toEqual({ version: 2, changed: true });
      expect(item(id)).toMatchObject({
        name: 'Primer',
        sku: 'PR-200',
        updatedBy: 'bob',
        version: 2,
      });
      expect(audits().at(-1)).toMatchObject({ action: 'item.updated', actorUid: 'bob' });
      expect(await code(asBobUpdate(id, { name: 'Again' }, 1))).toBe('STALE_VERSION');
    });

    it.each([
      ['the unit', { unit: { label: 'each' } }],
      ['the decimals', { precision: 0 }],
    ])('on: %s is refused, the whole call, nothing written', async (_label, changes) => {
      setSwitches({ editItems: true });
      expect(await code(asBobUpdate(id, { name: 'Primer', ...changes }))).toBe('PERMISSION_DENIED');
      expect(store.committed).toEqual([]);
    });

    it('levels need "Set low-stock levels" too', async () => {
      setSwitches({ editItems: true, setStockLevels: false });
      expect(await code(asBobUpdate(id, { minQuantity: 9 }))).toBe('STOCK_LEVELS_MANAGERS_ONLY');
      expect(store.committed).toEqual([]);
      setSwitches({ editItems: true, setStockLevels: true });
      expect(await asBobUpdate(id, { minQuantity: 9 })).toEqual({
        version: 2,
        changed: true,
      });
    });

    it('a field sent unchanged is not a change, so it is not refused', async () => {
      setSwitches({ editItems: true });
      expect(
        await asBobUpdate(id, { name: 'Primer', unit: { label: 'litre' }, precision: 2 }),
      ).toEqual({ version: 2, changed: true });
    });

    it('a manager edits everything with the switch off', async () => {
      setSwitches({ editItems: false, setStockLevels: false });
      expect(await update(id, { name: 'Primer', minQuantity: 1, precision: 2 })).toEqual({
        version: 2,
        changed: true,
      });
    });
  });
});

describe('createItem under contention (D-090)', () => {
  it('tries 10 times: nine conflicts still create once, ten give up and write nothing', async () => {
    const { aborted } = await import('../../../core/fake-firestore.testkit');
    store.beforeCommit = (attempt) => {
      if (attempt < 10) throw aborted();
    };
    await create();
    expect(store.attempts).toBe(10);
    const written = store.committed.length;
    expect(written).toBeGreaterThan(0);

    store.beforeCommit = () => {
      throw aborted();
    };
    store.committed.length = 0;
    await expect(create()).rejects.toMatchObject({ code: 10 });
    expect(store.attempts).toBe(10);
    expect(store.committed).toEqual([]);
    store.beforeCommit = undefined;
  });
});

describe('unit costs (D-136 §3)', () => {
  it('the first-cost rule (D-195): adding a cost prices the changes made without one', async () => {
    const { id } = await create();
    const used = await adjustStock(
      alice,
      {
        companyId: CID,
        itemId: id,
        requestId: '00000000-0000-4000-8000-0000000000b1',
        mode: 'delta',
        delta: -1.25,
      },
      { clock: fixedClock(NOW) },
    );
    const month = () => store.docs.get(`${base}/usageMonths/${id}_2026-10`);
    expect(month()).toMatchObject({ used: 1.25, usedCostMinor: 0, usedUnpriced: 1.25 });

    expect(await update(id, { unitCost: 1000 })).toEqual({ version: 2, changed: true });
    expect(store.docs.get(`${base}/movementCosts/${used.movementId}`)).toMatchObject({
      unitCostMinor: 1000,
      usedCostMinor: 1250,
    });
    expect(month()).toMatchObject({ used: 1.25, usedCostMinor: 1250, usedUnpriced: 0 });
  });

  const COST = (id: string) => `${base}/itemCosts/${id}`;
  const history = (id: string) =>
    [...store.docs.entries()]
      .filter(([path]) => path.startsWith(`${COST(id)}/costHistory/`))
      .map(([path, data]): Record<string, unknown> => ({ id: path.split('/').at(-1), ...data }));
  const costAudits = () => audits().filter((a) => a['action'] === 'item.cost_changed');
  // What an entry says (its summary and metadata), not its timestamps' digits.
  const auditText = () => audits().map((a) => [a['summary'], a['metadata']]);
  const bob = {
    companyId: CID,
    uid: 'bob',
    role: 'employee',
    capability: 'edit_item_details',
    displayName: 'Bob Employee',
  } as unknown as CompanyContext;
  const everySwitchOn = () => {
    const company = store.docs.get(base) as { settings: Record<string, unknown> };
    company.settings = {
      ...company.settings,
      employees: {
        addItems: true,
        editItems: true,
        setStockLevels: true,
        addCustomFields: true,
        receiveDeliveries: true,
        seeItemCosts: true,
      },
    };
  };
  const asBob = () =>
    store.docs.set(`${base}/members/bob`, {
      uid: 'bob',
      role: 'employee',
      status: 'active',
      displayName: 'Bob Employee',
    });

  it('a manager creates with a cost: the cost, its first history entry, an audit without the amount', async () => {
    const { id } = await create({ unitCost: 1250 });
    expect(store.docs.get(COST(id))).toEqual({
      unitCostMinor: 1250,
      updatedAt: Timestamp.fromDate(NOW),
      updatedBy: 'alice',
      version: 1,
    });
    expect(history(id)).toEqual([
      {
        id: '0001',
        unitCostMinor: 1250,
        currency: 'USD',
        at: Timestamp.fromDate(NOW),
        by: 'alice',
      },
    ]);
    expect(costAudits()).toEqual([
      expect.objectContaining({
        targetType: 'item',
        targetId: id,
        metadata: { name: 'Exterior primer', cost: 'added' },
      }),
    ]);
    expect(JSON.stringify(auditText())).not.toMatch(/1250|12\.5/);
    expect(item(id)).not.toHaveProperty('unitCost');
  });

  it('a cost of 0 is a cost; no unitCost writes nothing for costs', async () => {
    const { id } = await create({ unitCost: 0 });
    expect(store.docs.get(COST(id))).toMatchObject({ unitCostMinor: 0 });
    const { id: other } = await create({}, '00000000-0000-4000-8000-000000000002');
    expect(store.docs.get(COST(other))).toBeUndefined();
    expect(history(other)).toEqual([]);
    expect(costAudits()).toHaveLength(1);
  });

  it("the history records the company's currency; the cost itself has none", async () => {
    const company = store.docs.get(base) as { settings: Record<string, unknown> };
    company.settings = { ...company.settings, currency: 'CAD' };
    const { id } = await create({ unitCost: 999 });
    expect(history(id)).toEqual([expect.objectContaining({ currency: 'CAD' })]);
    expect(store.docs.get(COST(id))).not.toHaveProperty('currency');
  });

  it('a manager changes and then clears it: versions, history in order, audits without amounts', async () => {
    const { id } = await create({ unitCost: 1250 });
    expect(await update(id, { unitCost: 1300 })).toEqual({ version: 2, changed: true });
    expect(store.docs.get(COST(id))).toMatchObject({ unitCostMinor: 1300, version: 2 });
    expect(await update(id, { unitCost: null }, 2)).toEqual({ version: 3, changed: true });
    expect(store.docs.get(COST(id))).toBeUndefined();
    expect(history(id).map((h) => [h['id'], h['unitCostMinor']])).toEqual([
      ['0001', 1250],
      ['0002', 1300],
      ['0003', null],
    ]);
    expect(costAudits().map((a) => (a['metadata'] as Record<string, unknown>)['cost'])).toEqual([
      'added',
      'changed',
      'removed',
    ]);
    expect(JSON.stringify(auditText())).not.toMatch(/1250|1300|12\.5|13\.0/);
  });

  it('a cost change alone bumps the item version, with no item.updated entry', async () => {
    const { id } = await create({ unitCost: 1250 });
    expect(await update(id, { unitCost: 1400 })).toEqual({ version: 2, changed: true });
    expect(item(id)).toMatchObject({ version: 2, updatedBy: 'alice' });
    expect(audits().filter((a) => a['action'] === 'item.updated')).toEqual([]);
    expect(await code(update(id, { unitCost: 1500 }, 1))).toBe('STALE_VERSION');
  });

  it('the same cost again, or clearing no cost, changes nothing and writes nothing', async () => {
    const { id } = await create({ unitCost: 1250 });
    store.committed.length = 0;
    expect(await update(id, { unitCost: 1250 })).toEqual({ version: 1, changed: false });
    const { id: none } = await create({}, '00000000-0000-4000-8000-000000000002');
    store.committed.length = 0;
    expect(await update(none, { unitCost: null })).toEqual({ version: 1, changed: false });
    expect(store.committed).toEqual([]);
  });

  it('a details edit and a cost in one save: both written, both audited', async () => {
    const { id } = await create();
    expect(await update(id, { name: 'Primer', unitCost: 700 })).toEqual({
      version: 2,
      changed: true,
    });
    expect(item(id)).toMatchObject({ name: 'Primer' });
    expect(store.docs.get(COST(id))).toMatchObject({ unitCostMinor: 700 });
    expect(audits().map((a) => a['action'])).toEqual(
      expect.arrayContaining(['item.updated', 'item.cost_changed']),
    );
  });

  it.each([
    ['a cost', 1250],
    ['a clear', null],
  ])(
    'an employee sending %s is refused with every switch on; nothing written',
    async (_l, unitCost) => {
      const { id } = await create({ unitCost: 1250 });
      asBob();
      everySwitchOn();
      store.committed.length = 0;
      expect(
        await code(
          createItem(
            bob,
            {
              companyId: CID,
              requestId: '00000000-0000-4000-8000-000000000003',
              item: newItem({ minQuantity: null, unitCost }),
            },
            SERVER_REQ,
            deps,
          ),
        ),
      ).toBe('PERMISSION_DENIED');
      expect(
        await code(
          updateItem(
            bob,
            { companyId: CID, id, expectedVersion: 1, changes: { name: 'Primer', unitCost } },
            SERVER_REQ,
            deps,
          ),
        ),
      ).toBe('PERMISSION_DENIED');
      expect(store.committed).toEqual([]);
      expect(store.docs.get(COST(id))).toMatchObject({ unitCostMinor: 1250 });
    },
  );

  it("an employee's edit leaves the cost alone", async () => {
    const { id } = await create({ unitCost: 1250 });
    asBob();
    everySwitchOn();
    expect(
      await updateItem(
        bob,
        { companyId: CID, id, expectedVersion: 1, changes: { name: 'Primer' } },
        SERVER_REQ,
        deps,
      ),
    ).toEqual({ version: 2, changed: true });
    expect(store.docs.get(COST(id))).toMatchObject({ unitCostMinor: 1250, version: 1 });
    expect(history(id)).toHaveLength(1);
  });

  it('a demoted manager is refused: the role is the one re-read in the transaction', async () => {
    const { id } = await create();
    store.docs.set(`${base}/members/alice`, {
      uid: 'alice',
      role: 'employee',
      status: 'active',
      displayName: 'alice',
    });
    store.committed.length = 0;
    expect(await code(update(id, { unitCost: 100 }))).not.toBe('ok');
    expect(store.committed).toEqual([]);
  });

  it('the 501st change is refused (COST_HISTORY_FULL); nothing written, the history kept', async () => {
    const { id } = await create({ unitCost: 1 });
    for (let n = 2; n <= 500; n += 1) {
      store.docs.set(`${COST(id)}/costHistory/${String(n).padStart(4, '0')}`, {
        unitCostMinor: n,
        currency: 'USD',
        at: ts(0),
        by: 'alice',
      });
    }
    store.committed.length = 0;
    expect(await code(update(id, { unitCost: 9 }))).toBe('COST_HISTORY_FULL');
    expect(store.committed).toEqual([]);
    expect(history(id)).toHaveLength(500);
  });

  it('a stored "Reorder up to" is never touched by an edit (D-136 §6)', async () => {
    const { id } = await create();
    (item(id) as Record<string, unknown>)['reorderTarget'] = 12;
    expect(await update(id, { name: 'Primer', minQuantity: 2 })).toEqual({
      version: 2,
      changed: true,
    });
    expect(item(id)).toMatchObject({ name: 'Primer', minQuantity: 2, reorderTarget: 12 });
  });
});
