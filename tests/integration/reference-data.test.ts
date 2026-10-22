import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  auditEntryDocSchema,
  categoryDocSchema,
  locationDocSchema,
  MAX_REFERENCE_ENTRIES,
  supplierDocSchema,
} from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, setDoc, writeBatch } from 'firebase/firestore';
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
 * Categories, suppliers and locations over the wire (FR-REF, D-072, D-073): the callables, what
 * they store, what they audit, and that supplier contact details never reach the audit log.
 * Who may call them is covered by tenant-isolation and entitlement-contract.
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

beforeEach(async () => {
  await env.clearFirestore();
  await seedConfig(env);
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
});

const asAlice = (name: string, data: Record<string, unknown>) =>
  call(name, { companyId: COMPANY_A, ...data }, actors.alice.idToken);
const create = (entry: Record<string, unknown>, requestId: string = crypto.randomUUID()) =>
  asAlice('createReferenceEntry', { requestId, entry });
const update = (kind: string, id: string, expectedVersion: number, changes: object) =>
  asAlice('updateReferenceEntry', { kind, id, expectedVersion, changes });
const idOf = (res: { body: { result?: unknown } }) => (res.body.result as { id: string }).id;

async function read(path: string) {
  let data: Record<string, unknown> | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, path))).data();
  });
  return data;
}

async function auditLog() {
  let entries: Array<Record<string, unknown>> = [];
  await asAdmin(env, async (db) => {
    entries = (await getDocs(collection(db, `companies/${COMPANY_A}/auditLog`))).docs.map((d) =>
      d.data(),
    );
  });
  return entries;
}

/** Synthetic contact details; none may appear in any audit entry, in any form. */
const CONTACT = {
  contactName: 'Quentin Zylberstein',
  email: 'quentin.private@supplier-example.com',
  phone: '+1 (647) 555-0187 ext 42',
  notes: 'Call Quentin directly: 647 555 0123',
};
const FORBIDDEN_TEXT = [
  'quentin',
  'zylberstein',
  'supplier-example',
  'directly',
  'later.private',
] as const;
const FORBIDDEN_DIGITS = ['6475550187', '6475550123', '4165550000'] as const;

describe('the lifecycle of each kind', () => {
  it.each([
    ['category', categoryDocSchema, { name: 'Paint' }, { name: 'Paints' }],
    ['location', locationDocSchema, { name: 'Van', notes: 'Back left' }, { notes: null }],
    [
      'supplier',
      supplierDocSchema,
      { name: 'Acme', email: 'Orders@Acme.example' },
      { email: null },
    ],
  ] as const)('%s: create, edit, archive, restore', async (kind, schema, fields, changes) => {
    const created = await create({ kind, ...fields });
    expect(created.status).toBe(200);
    const id = idOf(created);
    const path = `companies/${COMPANY_A}/${{ category: 'categories', supplier: 'suppliers', location: 'locations' }[kind]}/${id}`;
    expect(schema.parse(await read(path))).toMatchObject({ status: 'active', version: 1 });

    expect((await update(kind, id, 1, changes)).body.result).toEqual({ version: 2, changed: true });
    const edited = schema.parse(await read(path));
    expect(edited.version).toBe(2);
    for (const [field, value] of Object.entries(changes)) {
      if (value === null) expect(edited).not.toHaveProperty(field);
      else expect(edited).toHaveProperty(field, value);
    }

    const target = { kind, id };
    expect((await asAlice('archiveReferenceEntry', target)).body.result).toEqual({ changed: true });
    expect((await asAlice('archiveReferenceEntry', target)).body.result).toEqual({
      changed: false,
    });
    expect(schema.parse(await read(path)).status).toBe('archived');
    expect((await asAlice('restoreReferenceEntry', target)).body.result).toEqual({ changed: true });
    expect(schema.parse(await read(path))).toMatchObject({ status: 'active', version: 4 });

    const actions = (await auditLog()).map((e) => auditEntryDocSchema.parse(e).action).sort();
    expect(actions).toEqual(
      [`${kind}.archived`, `${kind}.created`, `${kind}.restored`, `${kind}.updated`].sort(),
    );
  });

  it('a retried create (same requestId) returns the first entry: no NAME_TAKEN, one audit entry', async () => {
    const requestId = crypto.randomUUID();
    const [first, second] = await Promise.all([
      create({ kind: 'category', name: 'Brushes' }, requestId),
      create({ kind: 'category', name: 'Brushes' }, requestId),
    ]);
    expect(idOf(first)).toBe(idOf(second));
    expect(
      [first, second].map((r) => (r.body.result as { created: boolean }).created).sort(),
    ).toEqual([false, true]);
    expect(await auditLog()).toHaveLength(1);
  });

  it('a stale version is refused and changes nothing', async () => {
    const id = idOf(await create({ kind: 'category', name: 'Paint' }));
    await update('category', id, 1, { name: 'Paints' });
    const stale = await update('category', id, 1, { name: 'Pigments' });
    expect(stale.body.error?.message).toBe('STALE_VERSION');
    expect(await read(`companies/${COMPANY_A}/categories/${id}`)).toMatchObject({
      name: 'Paints',
    });
  });

  it(`refuses the ${String(MAX_REFERENCE_ENTRIES + 1)}th entry of one kind (D-073)`, async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      for (let start = 0; start < MAX_REFERENCE_ENTRIES; start += 250) {
        const batch = writeBatch(db);
        for (let i = start; i < Math.min(start + 250, MAX_REFERENCE_ENTRIES); i += 1) {
          batch.set(doc(db, `companies/${COMPANY_A}/locations/l${String(i).padStart(19, '0')}`), {
            status: 'archived',
          });
        }
        await batch.commit();
      }
    });
    const refused = await create({ kind: 'location', name: 'One too many' });
    expect(refused.body.error?.message).toBe('ENTRY_LIMIT_REACHED');
    expect((await create({ kind: 'category', name: 'Still fine' })).status).toBe(200);
  });
});

describe('supplier contact details never reach the audit log (D-072)', () => {
  it('create, edit every field, clear, archive and restore: only field names are recorded', async () => {
    const id = idOf(await create({ kind: 'supplier', name: 'Acme Paints', ...CONTACT }));
    expect(await read(`companies/${COMPANY_A}/suppliers/${id}`)).toMatchObject({
      contactName: CONTACT.contactName,
      email: CONTACT.email,
    });
    await update('supplier', id, 1, {
      contactName: 'Quentin Z.',
      email: 'later.private@supplier-example.com',
      phone: '416 555 0000',
      notes: 'Quentin prefers email',
    });
    await update('supplier', id, 2, { phone: null, notes: null });
    await update('supplier', id, 3, { name: 'Acme Paint Supply' });
    await asAlice('archiveReferenceEntry', { kind: 'supplier', id });
    await asAlice('restoreReferenceEntry', { kind: 'supplier', id });

    const entries = (await auditLog()).map((e) => auditEntryDocSchema.parse(e));
    expect(entries).toHaveLength(6);
    expect(entries.map((e) => e.metadata['changedFields']).filter(Boolean)).toEqual(
      expect.arrayContaining([
        'contactName,email,phone,notes',
        'contactName,email,phone,notes',
        'phone,notes',
        'name',
      ]),
    );

    const text = JSON.stringify(entries).toLowerCase();
    for (const value of FORBIDDEN_TEXT) expect(text, value).not.toContain(value);
    const digits = text.replace(/[^0-9]/g, '');
    for (const value of FORBIDDEN_DIGITS) expect(digits, value).not.toContain(value);
    // Every metadata key is one the audit log may hold for reference data, nothing else.
    for (const entry of entries) {
      for (const key of Object.keys(entry.metadata)) {
        expect(['name', 'nameFrom', 'changedFields']).toContain(key);
      }
    }
  });
});

describe('members read; nobody writes directly (rules v3)', () => {
  it('an employee reads the lists but cannot write them', async () => {
    await create({ kind: 'category', name: 'Paint' });
    const bob = env.authenticatedContext(actors.bob.uid, { email_verified: true }).firestore();
    expect((await getDocs(collection(bob, `companies/${COMPANY_A}/categories`))).size).toBe(1);
    await expect(
      setDoc(doc(bob, `companies/${COMPANY_A}/categories/AAAAAAAAAAAAAAAAAAAA`), { name: 'X' }),
    ).rejects.toMatchObject({ code: 'permission-denied' });
    const alice = env.authenticatedContext(actors.alice.uid, { email_verified: true }).firestore();
    await expect(
      setDoc(doc(alice, `companies/${COMPANY_A}/suppliers/AAAAAAAAAAAAAAAAAAAA`), { name: 'X' }),
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });
});

describe('employees add categories only (D-077)', () => {
  it('a category is created; a supplier or location is refused', async () => {
    const asBob = (entry: Record<string, unknown>) =>
      call(
        'createReferenceEntry',
        { companyId: COMPANY_A, requestId: crypto.randomUUID(), entry },
        actors.bob.idToken,
      );
    expect((await asBob({ kind: 'category', name: 'Paint' })).status).toBe(200);
    for (const kind of ['supplier', 'location']) {
      expect((await asBob({ kind, name: 'Acme' })).body.error?.message).toBe('PERMISSION_DENIED');
    }
    const id = idOf(await create({ kind: 'category', name: 'Brushes' }));
    for (const [name, data] of [
      [
        'updateReferenceEntry',
        { kind: 'category', id, expectedVersion: 1, changes: { name: 'B' } },
      ],
      ['archiveReferenceEntry', { kind: 'category', id }],
      ['restoreReferenceEntry', { kind: 'category', id }],
    ] as const) {
      const res = await call(name, { companyId: COMPANY_A, ...data }, actors.bob.idToken);
      expect(res.body.error?.message).toBe('PERMISSION_DENIED');
    }
  });
});
