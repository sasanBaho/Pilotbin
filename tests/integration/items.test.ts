import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  auditEntryDocSchema,
  companyDocSchema,
  itemCostDocSchema,
  itemCostHistoryDocSchema,
  itemDocSchema,
  stockMovementDocSchema,
  usageDocSchema,
} from '@pilotbin/shared';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getAggregateFromServer,
  getDoc,
  getDocs,
  setDoc,
  Timestamp,
  updateDoc,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  asAdmin,
  COMPANY_A,
  createActors,
  createRaceUsers,
  seedRaceManagers,
  seedSubscription,
  seedTenants,
  updateMembership,
  type Actors,
} from '../support/actors';
import { clearAuth, type TestUser } from '../support/auth-emulator';
import { call } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';
import { RACE_TIMEOUT_MS } from '../support/timeouts';
import {
  USAGE_SUMS,
  usagePeriods,
  usageQuery,
} from '../../apps/web/features/items/queries/usage-query';

/**
 * Items over the wire (FR-INV-01..04, FR-INV-09, D-072, D-075): the transaction that writes the
 * item, its initial movement, itemCount, the SKU guard and "Other" units, and the races the
 * design note promised.
 */
let env: RulesTestEnvironment;
let actors: Actors;
let racers: TestUser[];

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  await clearAuth();
  actors = await createActors();
  racers = await createRaceUsers(10, 'item-racer');
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await seedConfig(env);
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
});

const A = `companies/${COMPANY_A}`;
const item = (extra: Record<string, unknown> = {}) => ({
  name: 'Exterior primer',
  categoryId: null,
  supplierId: null,
  locationId: null,
  unit: { label: 'each' },
  precision: 0,
  quantity: 5,
  minQuantity: null,
  custom: {},
  ...extra,
});
const create = (
  extra: Record<string, unknown> = {},
  requestId: string = crypto.randomUUID(),
  token = actors.alice.idToken,
) => call('createItem', { companyId: COMPANY_A, requestId, item: item(extra) }, token);
const asAlice = (name: string, data: Record<string, unknown>) =>
  call(name, { companyId: COMPANY_A, ...data }, actors.alice.idToken);
const idOf = (res: { body: { result?: unknown } }) => (res.body.result as { id: string }).id;
const codeOf = (res: { body: { error?: { message: string } } }) => res.body.error?.message;

async function list(path: string) {
  let docs: Array<{ id: string; data: Record<string, unknown> }> = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, path))).docs.map((d) => ({ id: d.id, data: d.data() }));
  });
  return docs;
}
async function read(path: string) {
  let data: Record<string, unknown> | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, path))).data();
  });
  return data;
}
const usage = async () => usageDocSchema.parse(await read(`${A}/meta/usage`));
const company = async () => companyDocSchema.parse(await read(A));
const setMaxItems = (maxItems: number) =>
  seedSubscription(env, COMPANY_A, { limitOverrides: { maxItems } });

describe('create', () => {
  it('writes the item, its initial movement and itemCount together; members read the movement', async () => {
    const res = await create({ sku: 'PR-100', quantity: 0 });
    expect(res.body.result).toEqual({ id: expect.any(String) as unknown, created: true });
    const id = idOf(res);
    expect(itemDocSchema.parse(await read(`${A}/items/${id}`))).toMatchObject({
      quantity: 0,
      version: 1,
    });
    const movements = await list(`${A}/stockMovements`);
    expect(movements.map((m) => m.id)).toEqual([`init_${id}`]);
    expect(stockMovementDocSchema.parse(movements[0]?.data)).toMatchObject({
      itemId: id,
      previousQuantity: 0,
      newQuantity: 0,
      delta: 0,
      source: { type: 'initial' },
    });
    expect((await usage()).itemCount).toBe(1);

    // Rules (D-075): an employee reads movements; nobody writes, updates or deletes them.
    const bob = env.authenticatedContext(actors.bob.uid, { email_verified: true }).firestore();
    expect((await getDocs(collection(bob, `${A}/stockMovements`))).size).toBe(1);
    const alice = env.authenticatedContext(actors.alice.uid, { email_verified: true }).firestore();
    const ref = doc(alice, `${A}/stockMovements/init_${id}`);
    await expect(updateDoc(ref, { newQuantity: 99 })).rejects.toMatchObject({
      code: 'permission-denied',
    });
    await expect(deleteDoc(ref)).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(
      setDoc(doc(alice, `${A}/stockMovements/forged`), { delta: 1 }),
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it("a retry returns the first item; another manager's identical requestId makes a different one", async () => {
    await updateMembership(env, COMPANY_A, actors.bob, { role: 'manager' });
    const requestId = crypto.randomUUID();
    const first = await create({}, requestId);
    const again = await create({}, requestId);
    expect(again.body.result).toEqual({ id: idOf(first), created: false });
    const bobs = await create({}, requestId, actors.bob.idToken);
    expect((bobs.body.result as { created: boolean }).created).toBe(true);
    expect(idOf(bobs)).not.toBe(idOf(first));
    expect(await list(`${A}/items`)).toHaveLength(2);
    expect((await usage()).itemCount).toBe(2);
  });
});

describe('races', () => {
  it(
    'five parallel creates with one place left under maxItems: exactly one wins',
    async () => {
      await setMaxItems(3);
      for (let i = 0; i < 2; i += 1) expect((await create()).status).toBe(200);
      await seedRaceManagers(env, COMPANY_A, racers);
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, i) => create({}, crypto.randomUUID(), racers[i]?.idToken)),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      for (const lost of results.filter((r) => r.status !== 200)) {
        expect(codeOf(lost)).toBe('PLAN_LIMIT_EXCEEDED');
      }
      expect(await list(`${A}/items`)).toHaveLength(3);
      expect(await list(`${A}/stockMovements`)).toHaveLength(3);
      expect((await usage()).itemCount).toBe(3);
    },
    RACE_TIMEOUT_MS,
  );

  it(
    'ten parallel creates of one SKU in any case and spacing: exactly one wins',
    async () => {
      const skus = [
        'PR-1',
        'pr-1',
        ' PR-1 ',
        'Pr-1',
        'PR-1',
        'pR-1',
        'pr-1 ',
        'PR-1',
        'pr-1',
        'Pr-1',
      ];
      await seedRaceManagers(env, COMPANY_A, racers);
      const results = await Promise.all(
        skus.map((sku, i) => create({ sku }, crypto.randomUUID(), racers[i]?.idToken)),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      for (const lost of results.filter((r) => r.status !== 200)) {
        expect(codeOf(lost)).toBe('SKU_TAKEN');
      }
      expect(await list(`${A}/items`)).toHaveLength(1);
      expect((await usage()).itemCount).toBe(1);
      expect((await list(`${A}/uniq`)).filter((g) => g.id.startsWith('sku_'))).toHaveLength(1);
    },
    RACE_TIMEOUT_MS,
  );

  it(
    'six parallel creates with the same new "Other" unit: all succeed, the unit is added once',
    async () => {
      const labels = ['crate', 'Crate', ' CRATE', 'crate', 'CRATE ', 'Crate'];
      await seedRaceManagers(env, COMPANY_A, racers);
      const results = await Promise.all(
        labels.map((label, i) =>
          create(
            { unit: { other: { label, precision: 0 } } },
            crypto.randomUUID(),
            racers[i]?.idToken,
          ),
        ),
      );
      expect(results.every((r) => r.status === 200)).toBe(true);
      const units = (await company()).settings.units;
      expect(units.filter((u) => u.label.toLowerCase() === 'crate')).toHaveLength(1);
      const stored = new Set(
        (await list(`${A}/items`)).map((i) => itemDocSchema.parse(i.data).unit),
      );
      expect(stored.size).toBe(1);
    },
    RACE_TIMEOUT_MS,
  );

  it(
    'settings saves racing "Other" adds never lose either change',
    async () => {
      await seedRaceManagers(env, COMPANY_A, racers.slice(0, 1));
      for (let round = 0; round < 4; round += 1) {
        const { version } = await company();
        const allow = round % 2 === 0;
        const [created, saved] = await Promise.all([
          create(
            { unit: { other: { label: `unit ${String(round)}`, precision: 1 } }, precision: 1 },
            crypto.randomUUID(),
            racers[0]?.idToken,
          ),
          asAlice('updateCompanySettings', {
            expectedVersion: version,
            changes: { allowNegativeStock: allow },
          }),
        ]);
        expect(created.status).toBe(200);
        expect(saved.status).toBe(200);
        const after = await company();
        expect(after.settings.allowNegativeStock).toBe(allow);
        expect(after.settings.units.map((u) => u.label)).toContain(`unit ${String(round)}`);
      }
      const final = await company();
      expect(final.settings.units.map((u) => u.label)).toEqual([
        'each',
        'kg',
        'unit 0',
        'unit 1',
        'unit 2',
        'unit 3',
      ]);
      // "Other" never bumps the company version; only the four settings saves did.
      expect(final.version).toBe(5);
    },
    RACE_TIMEOUT_MS,
  );
});

describe('update, archive, restore', () => {
  it('a stale version is refused; an archived item is refused with ITEM_ARCHIVED', async () => {
    const id = idOf(await create());
    expect(
      (await asAlice('updateItem', { id, expectedVersion: 1, changes: { name: 'A' } })).status,
    ).toBe(200);
    const stale = await asAlice('updateItem', { id, expectedVersion: 1, changes: { name: 'B' } });
    expect(codeOf(stale)).toBe('STALE_VERSION');
    expect((await asAlice('archiveItem', { id })).body.result).toEqual({ changed: true });
    const archived = await asAlice('updateItem', {
      id,
      expectedVersion: 3,
      changes: { name: 'C' },
    });
    expect(codeOf(archived)).toBe('ITEM_ARCHIVED');
  });

  it('archive and restore move itemCount by one; restore is refused at maxItems', async () => {
    await setMaxItems(1);
    const id = idOf(await create({ sku: 'PR-9' }));
    await asAlice('archiveItem', { id });
    expect((await usage()).itemCount).toBe(0);
    expect(codeOf(await create({ sku: 'pr-9' }))).toBe('SKU_TAKEN_ARCHIVED');
    expect((await create()).status).toBe(200);
    expect(codeOf(await asAlice('restoreItem', { id }))).toBe('PLAN_LIMIT_EXCEEDED');
    expect((await usage()).itemCount).toBe(1);
  });

  it('an archive that would take itemCount below 0 is INTERNAL and writes nothing', async () => {
    const id = idOf(await create());
    await asAdmin(env, async (db) => {
      await updateDoc(doc(db, `${A}/meta/usage`), { itemCount: 0 });
    });
    expect(codeOf(await asAlice('archiveItem', { id }))).toBe('INTERNAL');
    expect(itemDocSchema.parse(await read(`${A}/items/${id}`)).status).toBe('active');
    expect((await usage()).itemCount).toBe(0);
  });

  it('restore recreates a lost SKU guard only when no other item holds the SKU', async () => {
    const id = idOf(await create({ sku: 'PR-7' }));
    await asAlice('archiveItem', { id });
    const [guard] = (await list(`${A}/uniq`)).filter((g) => g.id.startsWith('sku_'));
    await asAdmin(env, async (db) => {
      await deleteDoc(doc(db, `${A}/uniq/${guard?.id ?? ''}`));
    });
    const other = idOf(await create({ sku: 'pr-7' }));
    expect(codeOf(await asAlice('restoreItem', { id }))).toBe('SKU_TAKEN');
    await asAlice('archiveItem', { id: other });
    // Still held by the other (archived) item: still SKU_TAKEN.
    expect(codeOf(await asAlice('restoreItem', { id }))).toBe('SKU_TAKEN');
  });
});

describe('unit change (FR-INV-09) over the wire', () => {
  it('only an initial movement at 0: allowed; a later movement: confirmation needed', async () => {
    const id = idOf(await create({ quantity: 0 }));
    const ok = await asAlice('updateItem', {
      id,
      expectedVersion: 1,
      changes: { unit: { label: 'kg' }, precision: 3 },
    });
    expect(ok.body.result).toEqual({ version: 2, changed: true });

    await asAdmin(env, async (db) => {
      await setDoc(doc(db, `${A}/stockMovements/mv_later`), {
        itemId: id,
        itemName: 'Exterior primer',
        unit: 'kg',
        previousQuantity: 0,
        newQuantity: 2,
        delta: 2,
        source: { type: 'manual' },
        mode: 'delta',
        performedBy: actors.bob.uid,
        performedByName: 'Bob',
        requestId: crypto.randomUUID(),
        createdAt: Timestamp.now(),
      });
    });
    const back = { unit: { label: 'each' } };
    const refused = await asAlice('updateItem', { id, expectedVersion: 2, changes: back });
    expect(codeOf(refused)).toBe('UNIT_CHANGE_NEEDS_CONFIRMATION');
    const confirmed = await asAlice('updateItem', {
      id,
      expectedVersion: 2,
      changes: back,
      confirmUnitChange: true,
    });
    expect(confirmed.status).toBe(200);
  });
});

describe('audit entries identify no person (D-075)', () => {
  it('names and SKUs only: no description, custom text, or creator name', async () => {
    const field = await asAlice('createCustomField', {
      requestId: crypto.randomUUID(),
      field: { label: 'Notes', type: 'text', required: false },
    });
    const fieldId = idOf(field);
    const id = idOf(
      await create({
        sku: 'PR-5',
        description: 'Call Quentin Zylberstein before reordering',
        custom: { [fieldId]: 'Ask quentin.private@example.com' },
      }),
    );
    await asAlice('updateItem', {
      id,
      expectedVersion: 1,
      changes: { description: 'Quentin again', custom: { [fieldId]: 'Quentin 647 555 0187' } },
    });
    await asAlice('archiveItem', { id });
    const entries = (await list(`${A}/auditLog`))
      .map((e) => auditEntryDocSchema.parse(e.data))
      .filter((e) => e.action.startsWith('item.'));
    expect(entries.map((e) => e.action).sort()).toEqual([
      'item.archived',
      'item.created',
      'item.updated',
    ]);
    const metadata = JSON.stringify(entries.map((e) => [e.summary, e.metadata])).toLowerCase();
    for (const value of ['quentin', 'zylberstein', 'example.com', 'alice', 'bob', '6475550187']) {
      expect(metadata, value).not.toContain(value);
    }
    expect(entries.find((e) => e.action === 'item.updated')?.metadata).toEqual({
      name: 'Exterior primer',
      changedFields: 'description,custom',
    });
  });
});

describe('usage over the wire (D-101)', () => {
  it('every movement stores all four amounts; the card sums follow uses, adds and a correction', async () => {
    const id = idOf(await create({ quantity: 10 }));
    const adjust = async (delta: number, token: string) => {
      const res = await call(
        'adjustStock',
        { companyId: COMPANY_A, itemId: id, requestId: crypto.randomUUID(), mode: 'delta', delta },
        token,
      );
      expect(res.status).toBe(200);
      return (res.body.result as { movementId: string }).movementId;
    };
    const used = await adjust(-3, actors.bob.idToken);
    await adjust(5, actors.alice.idToken);
    // "Used 3" should have been "used 1".
    const corrected = await asAlice('correctMovement', {
      movementId: used,
      requestId: crypto.randomUUID(),
      intendedDelta: -1,
      note: 'Recounted',
    });
    expect(corrected.status).toBe(200);

    const movements = await list(`${A}/stockMovements`);
    expect(movements).toHaveLength(4);
    for (const m of movements) {
      const usage = m.data['usage'] as Record<string, unknown>;
      expect(Object.keys(usage).sort()).toEqual(
        ['at', 'countedHigher', 'countedLower', 'received', 'used'].sort(),
      );
      expect([usage['countedLower'], usage['countedHigher']]).toEqual([0, 0]);
    }
    expect(itemDocSchema.parse(await read(`${A}/items/${id}`)).usageFrom).toBeDefined();

    // As the app reads it, as an employee: this year's totals.
    const db = env
      .authenticatedContext(actors.bob.uid, { email_verified: true })
      .firestore() as unknown as Firestore;
    const year = usagePeriods(Date.now(), 'UTC').thisYear;
    const totals = (
      await getAggregateFromServer(usageQuery(db, COMPANY_A, id, year), USAGE_SUMS)
    ).data();
    // Used 3, corrected to 1: Used 1. Added 5: Received 5. The starting 10: neither.
    expect(totals).toEqual({ used: 1, received: 5, countedLower: 0, countedHigher: 0 });
  });
});

describe('the order link over the wire (D-097)', () => {
  const asBob = (name: string, data: Record<string, unknown>) =>
    call(name, { companyId: COMPANY_A, ...data }, actors.bob.idToken);

  it('any member sets it on a new item, normalised; the server refuses unsafe addresses', async () => {
    const byBob = await create(
      { orderLink: ' HTTPS://www.Amazon.ca/dp/B0SECRET1 ' },
      crypto.randomUUID(),
      actors.bob.idToken,
    );
    expect(byBob.status).toBe(200);
    const stored = itemDocSchema.parse(await read(`${A}/items/${idOf(byBob)}`));
    expect(stored.orderLink).toBe('https://www.amazon.ca/dp/B0SECRET1');

    for (const orderLink of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'http://shop.example.com/',
      'https://user:pw@shop.example.com/',
      'https://shop.example.com/a b',
      `https://shop.example.com/${'a'.repeat(600)}`,
    ]) {
      expect(codeOf(await create({ orderLink })), orderLink).toBe('INVALID_INPUT');
    }
    expect(await list(`${A}/items`)).toHaveLength(1);
  });

  it('only managers change or clear it; the audit never holds the address', async () => {
    const id = idOf(await create({ orderLink: 'https://www.amazon.ca/dp/B0SECRET1' }));
    for (const orderLink of ['https://evil.example/', null]) {
      const refused = await asBob('updateItem', { id, expectedVersion: 1, changes: { orderLink } });
      expect(codeOf(refused)).toBe('PERMISSION_DENIED');
    }
    const unsafe = await asAlice('updateItem', {
      id,
      expectedVersion: 1,
      changes: { orderLink: 'javascript:alert(1)' },
    });
    expect(codeOf(unsafe)).toBe('INVALID_INPUT');
    const changed = await asAlice('updateItem', {
      id,
      expectedVersion: 1,
      changes: { orderLink: 'https://shop.example.com/ink?ref=SECRET2' },
    });
    expect(changed.status).toBe(200);
    const cleared = await asAlice('updateItem', {
      id,
      expectedVersion: 2,
      changes: { orderLink: null },
    });
    expect(cleared.status).toBe(200);
    expect(itemDocSchema.parse(await read(`${A}/items/${id}`))).not.toHaveProperty('orderLink');

    const entries = (await list(`${A}/auditLog`))
      .map((e) => auditEntryDocSchema.parse(e.data))
      .filter((e) => e.action.startsWith('item.'));
    expect(entries.map((e) => e.metadata['orderLink']).sort()).toEqual([
      'added',
      'changed',
      'removed',
    ]);
    const elsewhere = JSON.stringify([
      ...(await list(`${A}/auditLog`)),
      ...(await list(`${A}/events`)),
      ...(await list(`${A}/stockMovements`)),
    ]);
    expect(elsewhere).not.toMatch(/SECRET|amazon|shop\.example|evil/);
  });
});

describe('employees (D-077)', () => {
  const asBob = (name: string, data: Record<string, unknown>) =>
    call(name, { companyId: COMPANY_A, ...data }, actors.bob.idToken);

  it('create an item, with stock levels too (D-131); never edit, archive or restore', async () => {
    const created = await create({ minQuantity: null }, crypto.randomUUID(), actors.bob.idToken);
    expect(created.status).toBe(200);
    const id = idOf(created);
    expect(itemDocSchema.parse(await read(`${A}/items/${id}`)).createdBy).toBe(actors.bob.uid);

    const levels = await create({ minQuantity: 2 }, crypto.randomUUID(), actors.bob.idToken);
    expect(levels.status).toBe(200);
    expect(itemDocSchema.parse(await read(`${A}/items/${idOf(levels)}`))).toMatchObject({
      minQuantity: 2,
    });

    for (const [name, data] of [
      ['updateItem', { id, expectedVersion: 1, changes: { name: 'Renamed' } }],
      ['archiveItem', { id }],
      ['restoreItem', { id }],
    ] as const) {
      expect(codeOf(await asBob(name, data))).toBe('PERMISSION_DENIED');
    }
    // The two Bob created; the refused calls added or removed none.
    expect(await list(`${A}/items`)).toHaveLength(2);
    expect((await usage()).itemCount).toBe(2);
  });

  it('"Edit item details" on (D-135): details save; the unit and decimals stay managers\' ', async () => {
    const created = await create({ minQuantity: null });
    const id = idOf(created);
    await asAdmin(env, (db) =>
      updateDoc(doc(db, A), { 'settings.employees': { editItems: true, setStockLevels: false } }),
    );
    try {
      const renamed = await asBob('updateItem', {
        id,
        expectedVersion: 1,
        changes: { name: 'Renamed by Bob', description: 'Shelf 3' },
      });
      expect(renamed.status).toBe(200);
      expect(itemDocSchema.parse(await read(`${A}/items/${id}`))).toMatchObject({
        name: 'Renamed by Bob',
        updatedBy: actors.bob.uid,
        version: 2,
      });
      for (const changes of [{ precision: 3 }, { unit: { label: 'kg' } }]) {
        expect(codeOf(await asBob('updateItem', { id, expectedVersion: 2, changes }))).toBe(
          'PERMISSION_DENIED',
        );
      }
      expect(
        codeOf(await asBob('updateItem', { id, expectedVersion: 2, changes: { minQuantity: 3 } })),
      ).toBe('STOCK_LEVELS_MANAGERS_ONLY');
      expect(itemDocSchema.parse(await read(`${A}/items/${id}`)).version).toBe(2);
      for (const name of ['archiveItem', 'restoreItem']) {
        expect(codeOf(await asBob(name, { id }))).toBe('PERMISSION_DENIED');
      }
    } finally {
      await asAdmin(env, (db) => updateDoc(doc(db, A), { 'settings.employees': deleteField() }));
    }
  });

  it('a unit added through "Other" is audited with who added it', async () => {
    const res = await create(
      { minQuantity: null, unit: { other: { label: 'crate', precision: 0 } } },
      crypto.randomUUID(),
      actors.bob.idToken,
    );
    expect(res.status).toBe(200);
    const added = (await list(`${A}/auditLog`))
      .map((e) => auditEntryDocSchema.parse(e.data))
      .filter((e) => e.action === 'unit.added');
    expect(added).toEqual([
      expect.objectContaining({
        actorUid: actors.bob.uid,
        metadata: { unit: 'crate', precision: 0 },
      }),
    ]);
  });
});

describe('unit costs over the wire (D-136)', () => {
  const asBob = (name: string, data: Record<string, unknown>) =>
    call(name, { companyId: COMPANY_A, ...data }, actors.bob.idToken);
  const costOf = (id: string) => read(`${A}/itemCosts/${id}`);

  it("a manager's cost is stored with its history; null clears it; audits carry no amount", async () => {
    const created = await create({ unitCost: 1250 });
    expect(created.status).toBe(200);
    const id = idOf(created);
    expect(itemCostDocSchema.parse(await costOf(id))).toMatchObject({
      unitCostMinor: 1250,
      updatedBy: actors.alice.uid,
      version: 1,
    });
    const cleared = await asAlice('updateItem', {
      id,
      expectedVersion: 1,
      changes: { unitCost: null },
    });
    expect(cleared.status).toBe(200);
    expect(await costOf(id)).toBeUndefined();
    const history = await list(`${A}/itemCosts/${id}/costHistory`);
    expect(
      history.map((h) => [h.id, itemCostHistoryDocSchema.parse(h.data).unitCostMinor]),
    ).toEqual([
      ['0001', 1250],
      ['0002', null],
    ]);
    const audits = (await list(`${A}/auditLog`))
      .map((e) => auditEntryDocSchema.parse(e.data))
      .filter((e) => e.action === 'item.cost_changed');
    // Audit IDs are random, so the order of a list says nothing.
    expect(audits.map((e) => e.metadata)).toEqual(
      expect.arrayContaining([
        { name: 'Exterior primer', cost: 'added' },
        { name: 'Exterior primer', cost: 'removed' },
      ]),
    );
    expect(audits).toHaveLength(2);
  });

  it("an employee's cost is refused with every switch on; nothing written", async () => {
    const id = idOf(await create({ unitCost: 1250 }));
    await asAdmin(env, (db) =>
      updateDoc(doc(db, A), {
        'settings.employees': {
          addItems: true,
          editItems: true,
          setStockLevels: true,
          addCustomFields: true,
          receiveDeliveries: true,
          seeItemCosts: true,
        },
      }),
    );
    try {
      expect(
        codeOf(
          await asBob('createItem', {
            requestId: crypto.randomUUID(),
            item: item({ unitCost: 5 }),
          }),
        ),
      ).toBe('PERMISSION_DENIED');
      for (const unitCost of [5, null]) {
        expect(
          codeOf(
            await asBob('updateItem', { id, expectedVersion: 1, changes: { name: 'B', unitCost } }),
          ),
        ).toBe('PERMISSION_DENIED');
      }
      expect(itemCostDocSchema.parse(await costOf(id)).unitCostMinor).toBe(1250);
      expect(await list(`${A}/items`)).toHaveLength(1);
    } finally {
      await asAdmin(env, (db) => updateDoc(doc(db, A), { 'settings.employees': deleteField() }));
    }
  });

  it('"Reorder up to" is refused on create and update (INVALID_INPUT); a stored one stays', async () => {
    expect(codeOf(await create({ reorderTarget: 10 }))).toBe('INVALID_INPUT');
    const id = idOf(await create());
    await asAdmin(env, (db) => updateDoc(doc(db, `${A}/items/${id}`), { reorderTarget: 10 }));
    expect(
      codeOf(
        await asAlice('updateItem', {
          id,
          expectedVersion: 1,
          changes: { reorderTarget: 12 },
        }),
      ),
    ).toBe('INVALID_INPUT');
    const renamed = await asAlice('updateItem', {
      id,
      expectedVersion: 1,
      changes: { name: 'Primer' },
    });
    expect(renamed.status).toBe(200);
    expect(itemDocSchema.parse(await read(`${A}/items/${id}`)).reorderTarget).toBe(10);
  });
});
