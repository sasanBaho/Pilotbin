import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  customFieldDocSchema,
  customValueProblem,
  itemDocSchema,
  MAX_ACTIVE_CUSTOM_FIELDS,
  selectableOptions,
  shownCustomValues,
  type FieldWithId,
} from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, setDoc, Timestamp } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  asAdmin,
  COMPANY_A,
  createActors,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { call } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * Custom fields over the wire (FR-INV-07, D-072, D-074): the callables, and what they mean for
 * an item that already holds values. The item is written here directly (item callables come in
 * slice 4); no custom-field callable may touch it, and the shared read model must show its
 * values as D-072 says.
 */
let env: RulesTestEnvironment;
let actors: Actors;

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

const FIELDS = `companies/${COMPANY_A}/customFields`;
const ITEM = `companies/${COMPANY_A}/items/itemAAAAAAAAAAAAAAA1`;
const opt = (id: string, label: string, status = 'active') => ({ id, label, status });
const asAlice = (name: string, data: Record<string, unknown>) =>
  call(name, { companyId: COMPANY_A, ...data }, actors.alice.idToken);
const createField = (field: Record<string, unknown>) =>
  asAlice('createCustomField', { requestId: crypto.randomUUID(), field });
const update = (id: string, expectedVersion: number, changes: Record<string, unknown>) =>
  asAlice('updateCustomField', { id, expectedVersion, changes });
const idOf = (res: { body: { result?: unknown } }) => (res.body.result as { id: string }).id;

async function fields(): Promise<FieldWithId[]> {
  let list: FieldWithId[] = [];
  await asAdmin(env, async (db) => {
    list = (await getDocs(collection(db, FIELDS))).docs.map((d) => ({
      id: d.id,
      field: customFieldDocSchema.parse(d.data()),
    }));
  });
  return list;
}

async function item() {
  let data: Record<string, unknown> | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, ITEM))).data();
  });
  return itemDocSchema.parse(data);
}

const shown = async () =>
  shownCustomValues(await fields(), (await item()).custom).map((v) => [
    v.label,
    v.option === undefined ? v.value : `${v.option.label}${v.option.archived ? ' (archived)' : ''}`,
  ]);

let finish: string;
let colour: string;
let itemBefore: string;

beforeEach(async () => {
  await env.clearFirestore();
  await seedConfig(env);
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
  finish = idOf(
    await createField({
      label: 'Finish',
      type: 'select',
      required: false,
      options: [opt('optMatte', 'Matte'), opt('optGloss', 'Gloss')],
    }),
  );
  colour = idOf(await createField({ label: 'Colour', type: 'text', required: false }));
  const now = Timestamp.now();
  await asAdmin(env, async (db) => {
    await setDoc(doc(db, ITEM), {
      name: 'Exterior primer, 1 L',
      nameLower: 'exterior primer, 1 l',
      categoryId: null,
      supplierId: null,
      locationId: null,
      custom: { [finish]: 'optGloss', [colour]: 'Teal' },
      unit: 'litre',
      precision: 2,
      quantity: 3.25,
      minQuantity: null,
      lowStock: false,
      status: 'active',
      procurement: { state: 'none' },
      createdAt: now,
      createdBy: actors.alice.uid,
      createdByName: 'Alice Manager',
      updatedAt: now,
      updatedBy: actors.alice.uid,
      version: 1,
    });
  });
  itemBefore = JSON.stringify(await item());
});

/** No custom-field callable ever writes an item. */
const itemUnchanged = async () => {
  expect(JSON.stringify(await item())).toBe(itemBefore);
};

describe('the four D-072 cases', () => {
  it('renaming a field or an option keeps item values attached', async () => {
    expect(await shown()).toEqual([
      ['Finish', 'Gloss'],
      ['Colour', 'Teal'],
    ]);
    const renamed = await update(finish, 1, {
      label: 'Surface',
      options: [opt('optMatte', 'Matte'), opt('optGloss', 'High gloss')],
    });
    expect(renamed.body.result).toEqual({ version: 2, changed: true });
    expect((await update(colour, 1, { label: 'Color' })).status).toBe(200);
    await itemUnchanged();
    expect(await shown()).toEqual([
      ['Surface', 'High gloss'],
      ['Color', 'Teal'],
    ]);
  });

  it('two options with the same label ignoring case are refused, and nothing is stored', async () => {
    const dup = await update(finish, 1, {
      options: [opt('optMatte', 'Matte'), opt('optGloss', 'Gloss'), opt('optMatt2', ' MATTE ')],
    });
    expect(dup.body.error?.message).toBe('INVALID_INPUT');
    const created = await createField({
      label: 'Sheen',
      type: 'select',
      required: false,
      options: [opt('optLowAA', 'Low'), opt('optLowBB', 'low')],
    });
    expect(created.body.error?.message).toBe('INVALID_INPUT');
    expect((await fields()).map((f) => f.field.label).sort()).toEqual(['Colour', 'Finish']);
    expect((await fields()).find((f) => f.id === finish)?.field.version).toBe(1);
  });

  it('an archived option is not selectable for new values but still shows on existing items', async () => {
    const archived = await update(finish, 1, {
      options: [opt('optMatte', 'Matte'), opt('optGloss', 'Gloss', 'archived')],
    });
    expect(archived.status).toBe(200);
    await itemUnchanged();
    const field = (await fields()).find((f) => f.id === finish)?.field;
    if (field === undefined) throw new Error('no field');
    expect(selectableOptions(field).map((o) => o.label)).toEqual(['Matte']);
    expect(customValueProblem(field, 'optGloss', undefined)).toBe('archived_option');
    expect(customValueProblem(field, 'optGloss', 'optGloss')).toBeNull();
    expect(await shown()).toEqual([
      ['Finish', 'Gloss (archived)'],
      ['Colour', 'Teal'],
    ]);
    // Removing it instead of archiving is refused.
    const removed = await update(finish, 2, { options: [opt('optMatte', 'Matte')] });
    expect(removed.body.error?.message).toBe('INVALID_INPUT');
  });

  it('archiving a field and restoring it brings its values back', async () => {
    const target = { id: colour };
    expect((await asAlice('archiveCustomField', target)).body.result).toEqual({ changed: true });
    await itemUnchanged();
    expect(await shown()).toEqual([['Finish', 'Gloss']]);
    expect((await asAlice('restoreCustomField', target)).body.result).toEqual({ changed: true });
    await itemUnchanged();
    expect(await shown()).toEqual([
      ['Finish', 'Gloss'],
      ['Colour', 'Teal'],
    ]);
  });
});

describe('deleting a field (D-210)', () => {
  it('refused while an item has a value, even archived; deleted once no item has one', async () => {
    const target = { id: colour };
    const inUse = await asAlice('deleteCustomField', target);
    expect(inUse.body.error?.message).toBe('FIELD_IN_USE');
    await asAlice('archiveCustomField', target);
    expect((await asAlice('deleteCustomField', target)).body.error?.message).toBe('FIELD_IN_USE');
    await itemUnchanged();
    expect((await fields()).map((f) => f.field.label).sort()).toEqual(['Colour', 'Finish']);

    // Once no item holds a value for it, the field goes, and its label is free again.
    await asAdmin(env, async (db) => {
      const data = (await getDoc(doc(db, ITEM))).data() as Record<string, unknown>;
      await setDoc(doc(db, ITEM), { ...data, custom: { [finish]: 'optGloss' } });
    });
    expect((await asAlice('deleteCustomField', target)).body.result).toEqual({ changed: true });
    expect((await fields()).map((f) => f.field.label)).toEqual(['Finish']);
    expect((await createField({ label: 'colour', type: 'text', required: false })).status).toBe(
      200,
    );
  });

  it('an employee cannot delete a field', async () => {
    const res = await call(
      'deleteCustomField',
      { companyId: COMPANY_A, id: colour },
      actors.bob.idToken,
    );
    expect(res.body.error?.message).toBe('PERMISSION_DENIED');
    expect((await fields()).some((f) => f.id === colour)).toBe(true);
  });
});

describe('the rest of the contract', () => {
  it('an employee adds an optional field, never a required one (D-131, D-134)', async () => {
    const asBob = (field: Record<string, unknown>) =>
      call(
        'createCustomField',
        { companyId: COMPANY_A, requestId: crypto.randomUUID(), field },
        actors.bob.idToken,
      );
    const before = (await fields()).length;
    const refused = await asBob({ label: 'Batch', type: 'text', required: true });
    expect(refused.body.error?.message).toBe('PERMISSION_DENIED');
    expect((await fields()).length).toBe(before);
    expect((await asBob({ label: 'Batch', type: 'text', required: false })).status).toBe(200);
    expect((await fields()).length).toBe(before + 1);
  });

  it('the type cannot be changed', async () => {
    expect((await update(colour, 1, { type: 'number' })).body.error?.message).toBe('INVALID_INPUT');
    expect((await fields()).find((f) => f.id === colour)?.field.type).toBe('text');
  });

  it(`at most ${String(MAX_ACTIVE_CUSTOM_FIELDS)} active fields; restoring past it is refused`, async () => {
    for (let i = 2; i < MAX_ACTIVE_CUSTOM_FIELDS; i += 1) {
      expect(
        (await createField({ label: `Field ${String(i)}`, type: 'boolean', required: false }))
          .status,
      ).toBe(200);
    }
    const over = await createField({ label: 'One too many', type: 'text', required: false });
    expect(over.body.error?.message).toBe('FIELD_LIMIT_REACHED');
    await asAlice('archiveCustomField', { id: colour });
    expect(
      (await createField({ label: 'Now it fits', type: 'text', required: false })).status,
    ).toBe(200);
    const restore = await asAlice('restoreCustomField', { id: colour });
    expect(restore.body.error?.message).toBe('FIELD_LIMIT_REACHED');
  });

  it('labels are unique ignoring case, and a retried create returns the first field', async () => {
    const taken = await createField({ label: 'FINISH', type: 'text', required: false });
    expect(taken.body.error?.message).toBe('NAME_TAKEN');
    const requestId = crypto.randomUUID();
    const field = { label: 'Width', type: 'number', required: true };
    const [a, b] = await Promise.all([
      asAlice('createCustomField', { requestId, field }),
      asAlice('createCustomField', { requestId, field }),
    ]);
    expect(idOf(a)).toBe(idOf(b));
    expect((await fields()).filter((f) => f.field.label === 'Width')).toHaveLength(1);
  });

  it('every action is audited by label and counts, never values', async () => {
    await update(finish, 1, {
      options: [
        opt('optMatte', 'Matte'),
        opt('optGloss', 'Gloss', 'archived'),
        opt('optSatin', 'Satin'),
      ],
    });
    let entries: Array<Record<string, unknown>> = [];
    await asAdmin(env, async (db) => {
      entries = (await getDocs(collection(db, `companies/${COMPANY_A}/auditLog`))).docs.map((d) =>
        d.data(),
      );
    });
    const updated = entries.find((e) => e['action'] === 'custom_field.updated');
    expect(updated?.['metadata']).toEqual({
      label: 'Finish',
      changedFields: 'options',
      optionsAdded: 1,
      optionsRenamed: 0,
      optionsArchived: 1,
      optionsRestored: 0,
    });
    expect(entries.filter((e) => e['action'] === 'custom_field.created')).toHaveLength(2);
  });

  it('members read field definitions; nobody writes them directly', async () => {
    const bob = env.authenticatedContext(actors.bob.uid, { email_verified: true }).firestore();
    expect((await getDocs(collection(bob, FIELDS))).size).toBe(2);
    const alice = env.authenticatedContext(actors.alice.uid, { email_verified: true }).firestore();
    await expect(setDoc(doc(alice, `${FIELDS}/${colour}`), { label: 'X' })).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });
});

describe('where a field shows (D-115)', () => {
  const codeOf = (res: { body: { error?: { message?: string } } }) => res.body.error?.message;

  it('"some" is stored and audited; absent stays absent (meaning all); items untouched', async () => {
    const voltage = idOf(
      await createField({ label: 'Voltage', type: 'text', required: false, appliesTo: 'some' }),
    );
    const all = await fields();
    expect(all.find((f) => f.id === voltage)?.field.appliesTo).toBe('some');
    expect(all.find((f) => f.id === colour)?.field.appliesTo).toBeUndefined();
    let created: Record<string, unknown> | undefined;
    await asAdmin(env, async (db) => {
      created = (await getDocs(collection(db, `companies/${COMPANY_A}/auditLog`))).docs
        .map((d) => d.data())
        .find((e) => e['action'] === 'custom_field.created' && e['targetId'] === voltage);
    });
    expect(created?.['metadata']).toMatchObject({ label: 'Voltage', appliesTo: 'some' });
    await itemUnchanged();
  });

  it('required with "some" is refused on create and on update, and nothing changes', async () => {
    const before = JSON.stringify(await fields());
    expect(
      codeOf(
        await createField({ label: 'Serial', type: 'text', required: true, appliesTo: 'some' }),
      ),
    ).toBe('INVALID_INPUT');
    expect(JSON.stringify(await fields())).toBe(before);
    // A required field can't become "some"; a "some" field can't become required.
    expect(codeOf(await update(colour, 1, { required: true }))).toBeUndefined();
    expect(codeOf(await update(colour, 2, { appliesTo: 'some' }))).toBe('INVALID_INPUT');
    expect(codeOf(await update(colour, 2, { required: true, appliesTo: 'some' }))).toBe(
      'INVALID_INPUT',
    );
    const voltage = idOf(
      await createField({ label: 'Voltage', type: 'text', required: false, appliesTo: 'some' }),
    );
    expect(codeOf(await update(voltage, 1, { required: true }))).toBe('INVALID_INPUT');
    expect((await fields()).find((f) => f.id === voltage)?.field).toMatchObject({
      required: false,
      appliesTo: 'some',
      version: 1,
    });
    await itemUnchanged();
  });

  it('appliesTo changes later, with the stored version, and is audited', async () => {
    const res = await update(colour, 1, { appliesTo: 'some' });
    expect(res.body.result).toEqual({ version: 2, changed: true });
    expect((await fields()).find((f) => f.id === colour)?.field.appliesTo).toBe('some');
    // Back to all, and the same again is no change.
    expect((await update(colour, 2, { appliesTo: 'all' })).body.result).toEqual({
      version: 3,
      changed: true,
    });
    expect((await update(colour, 3, { appliesTo: 'all' })).body.result).toEqual({
      version: 3,
      changed: false,
    });
    await itemUnchanged();
  });
});
