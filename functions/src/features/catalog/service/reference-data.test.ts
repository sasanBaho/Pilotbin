import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

/** Reference data (FR-REF, D-072, D-073) against the in-memory Firestore, with the real audit writer. */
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

import { fixedClock, MAX_REFERENCE_ENTRIES } from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';

import { writeAudit } from '../../../core/audit';
import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { guardId } from '../../../core/uniqueness';
import {
  createReferenceEntry,
  deriveEntryId,
  setReferenceEntryStatus,
  updateReferenceEntry,
} from './reference-data';

const CID = '0123456789abcdef0123456789abcdef';
const NOW = new Date('2026-10-22T12:00:00Z');
const ts = (ms: number) => Timestamp.fromMillis(ms);
const context = {
  companyId: CID,
  uid: 'alice',
  role: 'manager',
  capability: 'manage_catalog',
  displayName: 'Alice',
} as unknown as CompanyContext;
const deps = { clock: fixedClock(NOW), writeAudit };
const REQ = '00000000-0000-4000-8000-000000000001';
const SERVER_REQ = '00000000-0000-4000-8000-0000000000aa';
const base = `companies/${CID}`;
const OTHER = 'otherEntryAAAAAAAAA1';

/** Contact details that must never reach an audit entry (D-072). */
const CONTACT = {
  contactName: 'Priya Contactperson',
  email: 'priya.private@supplier-example.com',
  phone: '+1 (416) 555-0142',
  notes: 'Ask for Priya on her mobile 4165550199',
};

function seed({ member = {}, subscription = {} } = {}) {
  store.docs.clear();
  store.committed.length = 0;
  store.beforeCommit = undefined;
  store.docs.set(`${base}/members/alice`, {
    uid: 'alice',
    role: 'manager',
    status: 'active',
    displayName: 'Alice',
    ...member,
  });
  // The company itself (D-120: the access check reads its status).
  store.docs.set(base, {
    name: 'Maple Hardware',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts(0),
    settings: {
      units: [{ label: 'each', precision: 0 }],
      allowNegativeStock: false,
      followUp: { minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 5 },
      lowStock: { digest: false },
      notificationDefaults: {},
    },
    createdAt: ts(0),
    createdBy: 'alice',
    updatedAt: ts(0),
    version: 1,
  });
  store.docs.set(`${base}/billing/subscription`, {
    status: 'trialing',
    trialStartedAt: ts(NOW.getTime() - 1000),
    trialEndsAt: ts(NOW.getTime() + 60_000),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(NOW.getTime()),
    version: 1,
    ...subscription,
  });
}

const entry = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  nameLower: name.toLowerCase(),
  status: 'active',
  createdAt: ts(0),
  createdBy: 'alice',
  updatedAt: ts(0),
  version: 1,
  ...extra,
});
const audits = () =>
  [...store.docs.entries()]
    .filter(([path]) => path.startsWith(`${base}/auditLog/`))
    .map(([, data]) => data);
const writesTo = (segment: string) =>
  store.committed.filter((write) => write.path.includes(`/${segment}/`));
const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
};

const create = (newEntry: Record<string, unknown>, requestId = REQ) =>
  createReferenceEntry(
    context,
    { companyId: CID, requestId, entry: newEntry } as never,
    SERVER_REQ,
    deps,
  );
const update = (kind: string, id: string, changes: Record<string, unknown>, expectedVersion = 1) =>
  updateReferenceEntry(
    context,
    { companyId: CID, kind, id, expectedVersion, changes } as never,
    SERVER_REQ,
    deps,
  );
const setStatus = (kind: string, id: string, status: 'active' | 'archived') =>
  setReferenceEntryStatus(context, { companyId: CID, kind, id } as never, status, SERVER_REQ, deps);

beforeEach(() => {
  seed();
});

describe('createReferenceEntry', () => {
  it('stores the entry, reserves its name and writes one audit entry naming it', async () => {
    const result = await create({ kind: 'category', name: 'Paint' });
    expect(result).toEqual({ id: deriveEntryId(context, 'category', REQ), created: true });
    expect(store.docs.get(`${base}/categories/${result.id}`)).toMatchObject({
      name: 'Paint',
      nameLower: 'paint',
      status: 'active',
      createdBy: 'alice',
      version: 1,
    });
    expect(store.docs.get(`${base}/uniq/${guardId('category', 'Paint')}`)).toMatchObject({
      refId: result.id,
    });
    expect(audits()).toEqual([
      expect.objectContaining({
        action: 'category.created',
        targetType: 'category',
        targetId: result.id,
        metadata: { name: 'Paint' },
        requestId: SERVER_REQ,
        actorUid: 'alice',
      }),
    ]);
  });

  it('a retry with the same requestId returns the same entry and writes nothing', async () => {
    const first = await create({ kind: 'location', name: 'Back shelf' });
    const writes = store.committed.length;
    expect(await create({ kind: 'location', name: 'Back shelf' })).toEqual({
      id: first.id,
      created: false,
    });
    expect(store.committed).toHaveLength(writes);
  });

  it('the ID is 20 letters and digits, differs by company, user, kind and request', () => {
    const id = deriveEntryId(context, 'category', REQ);
    expect(id).toMatch(/^[A-Za-z0-9]{20}$/);
    expect(deriveEntryId(context, 'supplier', REQ)).not.toBe(id);
    expect(deriveEntryId({ ...context, uid: 'bob' }, 'category', REQ)).not.toBe(id);
    expect(
      deriveEntryId({ ...context, companyId: CID.replace('0', '1') }, 'category', REQ),
    ).not.toBe(id);
    expect(deriveEntryId(context, 'category', REQ.replace('1', '2'))).not.toBe(id);
  });

  it('a name used by another entry is NAME_TAKEN, or NAME_TAKEN_ARCHIVED if archived (D-072)', async () => {
    store.docs.set(`${base}/uniq/${guardId('supplier', 'Acme')}`, {
      kind: 'supplier',
      refId: OTHER,
      createdAt: ts(0),
    });
    store.docs.set(`${base}/suppliers/${OTHER}`, entry('Acme'));
    expect(await code(create({ kind: 'supplier', name: ' ACME ' }))).toBe('NAME_TAKEN');
    store.docs.set(`${base}/suppliers/${OTHER}`, entry('Acme', { status: 'archived' }));
    expect(await code(create({ kind: 'supplier', name: 'acme' }))).toBe('NAME_TAKEN_ARCHIVED');
    expect(store.committed).toEqual([]);
  });

  it(`at most ${String(MAX_REFERENCE_ENTRIES)} of one kind, archived included (D-073)`, async () => {
    for (let i = 0; i < MAX_REFERENCE_ENTRIES - 1; i += 1) {
      const status = i % 2 === 0 ? 'active' : 'archived';
      store.docs.set(`${base}/categories/c${String(i).padStart(19, '0')}`, { status });
    }
    expect(await code(create({ kind: 'category', name: 'Last one' }))).toBe('ok');
    expect(await code(create({ kind: 'category', name: 'One more' }, REQ.replace('1', '3')))).toBe(
      'ENTRY_LIMIT_REACHED',
    );
    // Other kinds have their own allowance.
    expect(await code(create({ kind: 'location', name: 'One more' }))).toBe('ok');
  });

  it('a manager demoted during the request writes nothing', async () => {
    seed({ member: { role: 'employee' } });
    expect(await code(create({ kind: 'category', name: 'Paint' }))).toBe('PERMISSION_DENIED');
    expect(store.committed).toEqual([]);
  });

  it('a trial that ends during the request writes nothing', async () => {
    seed({ subscription: { trialEndsAt: ts(NOW.getTime() - 1) } });
    expect(await code(create({ kind: 'category', name: 'Paint' }))).toBe('ENTITLEMENT_READ_ONLY');
    expect(store.committed).toEqual([]);
  });
});

describe('updateReferenceEntry', () => {
  const ID = 'categoryAAAAAAAAAAA1';
  beforeEach(() => {
    store.docs.set(`${base}/categories/${ID}`, entry('Paint'));
    store.docs.set(`${base}/uniq/${guardId('category', 'Paint')}`, {
      kind: 'category',
      refId: ID,
      createdAt: ts(0),
    });
  });

  it('a rename moves the guard, bumps the version and audits the old and new names', async () => {
    expect(await update('category', ID, { name: 'Paints' })).toEqual({ version: 2, changed: true });
    expect(store.docs.get(`${base}/categories/${ID}`)).toMatchObject({
      name: 'Paints',
      nameLower: 'paints',
      version: 2,
      updatedAt: Timestamp.fromDate(NOW),
    });
    expect(store.docs.has(`${base}/uniq/${guardId('category', 'Paint')}`)).toBe(false);
    expect(store.docs.has(`${base}/uniq/${guardId('category', 'Paints')}`)).toBe(true);
    expect(audits()).toEqual([
      expect.objectContaining({
        action: 'category.updated',
        metadata: { name: 'Paints', changedFields: 'name', nameFrom: 'Paint' },
      }),
    ]);
  });

  it('a case-only rename changes the display name and keeps the guard', async () => {
    expect(await update('category', ID, { name: 'PAINT' })).toEqual({ version: 2, changed: true });
    expect(writesTo('uniq')).toEqual([]);
    expect(store.docs.get(`${base}/categories/${ID}`)).toMatchObject({ name: 'PAINT' });
  });

  it('nothing new: no version check, no write, no audit', async () => {
    expect(await update('category', ID, { name: 'Paint' }, 7)).toEqual({
      version: 1,
      changed: false,
    });
    expect(store.committed).toEqual([]);
  });

  it('a stale version is STALE_VERSION', async () => {
    expect(await code(update('category', ID, { name: 'Paints' }, 2))).toBe('STALE_VERSION');
    expect(store.committed).toEqual([]);
  });

  it('an unknown ID is ENTRY_NOT_FOUND; a malformed stored entry is INTERNAL', async () => {
    expect(await code(update('category', OTHER, { name: 'X' }))).toBe('ENTRY_NOT_FOUND');
    // A category ID is not a supplier ID: each kind is its own collection.
    expect(await code(update('supplier', ID, { name: 'X' }))).toBe('ENTRY_NOT_FOUND');
    store.docs.set(`${base}/categories/${ID}`, { name: 'Paint' });
    expect(await code(update('category', ID, { name: 'X' }))).toBe('INTERNAL');
  });

  it('renaming onto a name another entry holds is refused', async () => {
    store.docs.set(`${base}/categories/${OTHER}`, entry('Brushes'));
    store.docs.set(`${base}/uniq/${guardId('category', 'Brushes')}`, {
      kind: 'category',
      refId: OTHER,
      createdAt: ts(0),
    });
    expect(await code(update('category', ID, { name: 'brushes' }))).toBe('NAME_TAKEN');
  });
});

describe('supplier contact details never reach the audit log (D-072)', () => {
  const values = Object.values(CONTACT);
  /** Every audit entry, as text, must contain none of the contact values in any case. */
  const assertNoContactDetails = () => {
    const text = JSON.stringify(audits()).toLowerCase();
    for (const value of values) {
      expect(text).not.toContain(value.toLowerCase());
    }
    // Digits of the phone numbers, however they are formatted.
    expect(text.replace(/[^0-9]/g, '')).not.toContain('4165550142');
    expect(text.replace(/[^0-9]/g, '')).not.toContain('4165550199');
  };

  it('on create: only the names of the fields that were given', async () => {
    const { id } = await create({ kind: 'supplier', name: 'Acme Paints', ...CONTACT });
    expect(store.docs.get(`${base}/suppliers/${id}`)).toMatchObject(CONTACT);
    expect(audits()[0]?.['metadata']).toEqual({
      name: 'Acme Paints',
      changedFields: 'contactName,email,phone,notes',
    });
    assertNoContactDetails();
  });

  it('on update, clear, archive and restore: field names only', async () => {
    const { id } = await create({ kind: 'supplier', name: 'Acme Paints' });
    await update('supplier', id, CONTACT, 1);
    await update('supplier', id, { email: 'other.private@supplier-example.com', phone: null }, 2);
    await setStatus('supplier', id, 'archived');
    await setStatus('supplier', id, 'active');
    expect(audits().map((a) => a['metadata'])).toEqual(
      expect.arrayContaining([
        { name: 'Acme Paints', changedFields: 'contactName,email,phone,notes' },
        { name: 'Acme Paints', changedFields: 'email,phone' },
      ]),
    );
    expect(store.docs.get(`${base}/suppliers/${id}`)).not.toHaveProperty('phone');
    assertNoContactDetails();
    expect(JSON.stringify(audits())).not.toContain('other.private');
  });

  it('location notes are treated the same way', async () => {
    const { id } = await create({ kind: 'location', name: 'Van', notes: CONTACT.notes });
    await update('location', id, { notes: null }, 1);
    expect(audits().map((a) => a['metadata'])).toEqual([
      { name: 'Van', changedFields: 'notes' },
      { name: 'Van', changedFields: 'notes' },
    ]);
    assertNoContactDetails();
  });
});

describe('archive and restore', () => {
  const ID = 'locationAAAAAAAAAAA1';
  beforeEach(() => {
    store.docs.set(`${base}/locations/${ID}`, entry('Van'));
    store.docs.set(`${base}/uniq/${guardId('location', 'Van')}`, {
      kind: 'location',
      refId: ID,
      createdAt: ts(0),
    });
  });

  it('archiving keeps the guard (the name stays reserved) and is audited once', async () => {
    expect(await setStatus('location', ID, 'archived')).toEqual({ changed: true });
    expect(store.docs.get(`${base}/locations/${ID}`)).toMatchObject({
      status: 'archived',
      version: 2,
    });
    expect(store.docs.has(`${base}/uniq/${guardId('location', 'Van')}`)).toBe(true);
    expect(await setStatus('location', ID, 'archived')).toEqual({ changed: false });
    expect(audits()).toEqual([
      expect.objectContaining({ action: 'location.archived', metadata: { name: 'Van' } }),
    ]);
  });

  it('restoring brings it back; a lost guard is recreated', async () => {
    store.docs.set(`${base}/locations/${ID}`, entry('Van', { status: 'archived' }));
    store.docs.delete(`${base}/uniq/${guardId('location', 'Van')}`);
    expect(await setStatus('location', ID, 'active')).toEqual({ changed: true });
    expect(store.docs.get(`${base}/locations/${ID}`)).toMatchObject({ status: 'active' });
    expect(store.docs.get(`${base}/uniq/${guardId('location', 'Van')}`)).toMatchObject({
      refId: ID,
    });
    expect(audits()).toEqual([expect.objectContaining({ action: 'location.restored' })]);
  });

  it('restoring when another entry holds the name is refused', async () => {
    store.docs.set(`${base}/locations/${ID}`, entry('Van', { status: 'archived' }));
    store.docs.set(`${base}/locations/${OTHER}`, entry('Van'));
    store.docs.set(`${base}/uniq/${guardId('location', 'Van')}`, {
      kind: 'location',
      refId: OTHER,
      createdAt: ts(0),
    });
    expect(await code(setStatus('location', ID, 'active'))).toBe('NAME_TAKEN');
    expect(store.committed).toEqual([]);
  });

  it('an unknown ID is ENTRY_NOT_FOUND', async () => {
    expect(await code(setStatus('location', OTHER, 'archived'))).toBe('ENTRY_NOT_FOUND');
  });
});

describe('employees add categories only (D-077)', () => {
  const bob = {
    companyId: CID,
    uid: 'bob',
    role: 'employee',
    capability: 'create_categories',
    displayName: 'Bob',
  } as unknown as CompanyContext;
  beforeEach(() => {
    store.docs.set(`${base}/members/bob`, {
      uid: 'bob',
      role: 'employee',
      status: 'active',
      displayName: 'Bob',
    });
  });
  const asBob = (entry: Record<string, unknown>) =>
    createReferenceEntry(bob, { companyId: CID, requestId: REQ, entry } as never, SERVER_REQ, deps);

  it('a category: created and attributed', async () => {
    const { id } = await asBob({ kind: 'category', name: 'Paint' });
    expect(store.docs.get(`${base}/categories/${id}`)).toMatchObject({ createdBy: 'bob' });
  });

  it.each(['supplier', 'location'])('a %s: PERMISSION_DENIED, nothing written', async (kind) => {
    expect(await code(asBob({ kind, name: 'Acme' }))).toBe('PERMISSION_DENIED');
    expect(store.committed).toEqual([]);
  });
});

describe('createReferenceEntry under contention (D-090)', () => {
  it('tries 10 times: nine conflicts still create once, ten give up and write nothing', async () => {
    const { aborted } = await import('../../../core/fake-firestore.testkit');
    store.beforeCommit = (attempt) => {
      if (attempt < 10) throw aborted();
    };
    await create({ kind: 'category', name: 'Primers' });
    expect(store.attempts).toBe(10);
    const written = store.committed.length;
    expect(written).toBeGreaterThan(0);

    store.beforeCommit = () => {
      throw aborted();
    };
    store.committed.length = 0;
    await expect(create({ kind: 'category', name: 'Brushes' })).rejects.toMatchObject({ code: 10 });
    expect(store.attempts).toBe(10);
    expect(store.committed).toEqual([]);
    store.beforeCommit = undefined;
  });
});
