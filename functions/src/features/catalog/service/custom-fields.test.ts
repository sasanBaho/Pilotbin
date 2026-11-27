import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

/** Custom fields (FR-INV-07, D-072, D-074) against the in-memory Firestore and the real audit. */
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

import { fixedClock, MAX_ACTIVE_CUSTOM_FIELDS, MAX_CUSTOM_FIELDS } from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';

import { writeAudit } from '../../../core/audit';
import type { CompanyContext } from '../../../core/company-context';
import { deriveRequestDocId } from '../../../core/derived-id';
import { AppError } from '../../../core/errors';
import {
  createCustomField,
  deleteCustomField,
  setCustomFieldStatus,
  updateCustomField,
} from './custom-fields';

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
const ID = 'finishAAAAAAAAAAAAA1';
const ITEM = `${base}/items/itemAAAAAAAAAAAAAAA1`;

const opt = (id: string, label: string, status = 'active') => ({ id, label, status });
const fieldDoc = (extra: Record<string, unknown> = {}) => ({
  label: 'Finish',
  type: 'select',
  options: [opt('optMatte', 'Matte'), opt('optGloss', 'Gloss')],
  required: false,
  order: 0,
  status: 'active',
  createdAt: ts(0),
  createdBy: 'alice',
  updatedAt: ts(0),
  version: 1,
  ...extra,
});

function seed() {
  store.docs.clear();
  store.committed.length = 0;
  store.docs.set(`${base}/members/alice`, {
    uid: 'alice',
    role: 'manager',
    status: 'active',
    displayName: 'Alice',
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
  });
  store.docs.set(`${base}/customFields/${ID}`, fieldDoc());
  // An item that uses the field: no custom-field operation may touch it.
  store.docs.set(ITEM, { custom: { [ID]: 'optGloss' } });
}

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
};
const audits = () =>
  [...store.docs.entries()]
    .filter(([path]) => path.startsWith(`${base}/auditLog/`))
    .map(([, data]) => data);
const create = (field: Record<string, unknown>, requestId = REQ) =>
  createCustomField(context, { companyId: CID, requestId, field } as never, SERVER_REQ, deps);
const update = (changes: Record<string, unknown>, expectedVersion = 1, id = ID) =>
  updateCustomField(context, { companyId: CID, id, expectedVersion, changes }, SERVER_REQ, deps);
const setStatus = (status: 'active' | 'archived', id = ID) =>
  setCustomFieldStatus(context, { companyId: CID, id }, status, SERVER_REQ, deps);
const stored = (id = ID) => store.docs.get(`${base}/customFields/${id}`);
const itemUntouched = () => {
  expect(store.committed.filter((w) => w.path.includes('/items/'))).toEqual([]);
  expect(store.docs.get(ITEM)).toEqual({ custom: { [ID]: 'optGloss' } });
};

beforeEach(seed);

describe('createCustomField', () => {
  it('stores the field last, active, with its options; audits label and type', async () => {
    const result = await create({ label: 'Width', type: 'number', required: true });
    expect(result).toEqual({ id: deriveRequestDocId(context, 'customField', REQ), created: true });
    expect(stored(result.id)).toMatchObject({
      label: 'Width',
      type: 'number',
      required: true,
      order: 1,
      status: 'active',
      version: 1,
    });
    expect(stored(result.id)).not.toHaveProperty('options');
    expect(audits()).toEqual([
      expect.objectContaining({
        action: 'custom_field.created',
        targetId: result.id,
        metadata: { label: 'Width', type: 'number', required: true, appliesTo: 'all' },
      }),
    ]);
  });

  it('a retry with the same requestId returns the same field and writes nothing', async () => {
    const first = await create({ label: 'Width', type: 'number', required: false });
    const writes = store.committed.length;
    expect(await create({ label: 'Width', type: 'number', required: false })).toEqual({
      id: first.id,
      created: false,
    });
    expect(store.committed).toHaveLength(writes);
  });

  it('labels are unique ignoring case, archived fields included', async () => {
    expect(await code(create({ label: ' FINISH ', type: 'text', required: false }))).toBe(
      'NAME_TAKEN',
    );
    store.docs.set(`${base}/customFields/${ID}`, fieldDoc({ status: 'archived' }));
    expect(await code(create({ label: 'finish', type: 'text', required: false }))).toBe(
      'NAME_TAKEN_ARCHIVED',
    );
  });

  it(`at most ${String(MAX_ACTIVE_CUSTOM_FIELDS)} active and ${String(MAX_CUSTOM_FIELDS)} in all`, async () => {
    for (let i = 1; i < MAX_ACTIVE_CUSTOM_FIELDS; i += 1) {
      store.docs.set(
        `${base}/customFields/f${String(i).padStart(19, '0')}`,
        fieldDoc({ label: `Field ${String(i)}`, order: i }),
      );
    }
    expect(await code(create({ label: 'One more', type: 'text', required: false }))).toBe(
      'FIELD_LIMIT_REACHED',
    );
    // Archived fields don't count toward 25…
    store.docs.set(`${base}/customFields/${ID}`, fieldDoc({ status: 'archived' }));
    expect(await code(create({ label: 'One more', type: 'text', required: false }))).toBe('ok');
    // …but do toward 100.
    for (let i = MAX_ACTIVE_CUSTOM_FIELDS; i < MAX_CUSTOM_FIELDS; i += 1) {
      store.docs.set(
        `${base}/customFields/f${String(i).padStart(19, '0')}`,
        fieldDoc({ label: `Field ${String(i)}`, order: i % 999, status: 'archived' }),
      );
    }
    expect(
      await code(
        create({ label: 'Too many', type: 'text', required: false }, REQ.replace('1', '2')),
      ),
    ).toBe('ENTRY_LIMIT_REACHED');
  });

  it('a trial that ends during the request writes nothing', async () => {
    store.docs.set(`${base}/billing/subscription`, {
      ...store.docs.get(`${base}/billing/subscription`),
      trialEndsAt: ts(NOW.getTime() - 1),
    });
    expect(await code(create({ label: 'Width', type: 'number', required: false }))).toBe(
      'ENTITLEMENT_READ_ONLY',
    );
    expect(store.committed).toEqual([]);
  });
});

describe('an employee adding a field (D-131, D-134, D-135)', () => {
  const bob = {
    companyId: CID,
    uid: 'bob',
    role: 'employee',
    capability: 'create_custom_fields',
    displayName: 'Bob',
  } as unknown as CompanyContext;
  const asBob = (field: Record<string, unknown>) =>
    createCustomField(bob, { companyId: CID, requestId: REQ, field } as never, SERVER_REQ, deps);
  const setSwitches = (employees: Record<string, boolean>) => {
    const company = store.docs.get(base) as { settings: Record<string, unknown> };
    company.settings = { ...company.settings, employees };
  };
  beforeEach(() => {
    store.docs.set(`${base}/members/bob`, {
      uid: 'bob',
      role: 'employee',
      status: 'active',
      displayName: 'Bob',
    });
  });

  it('adds an optional field while "Add custom fields" is on (the default)', async () => {
    const { created } = await asBob({ label: 'Colour', type: 'text', required: false });
    expect(created).toBe(true);
  });

  it('a required field is refused, nothing written, even with the switch on (D-134)', async () => {
    setSwitches({ addCustomFields: true });
    await expect(asBob({ label: 'Colour', type: 'text', required: true })).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    expect(store.committed).toEqual([]);
  });

  it('with the switch off, any field is refused, nothing written', async () => {
    setSwitches({ addCustomFields: false });
    await expect(asBob({ label: 'Colour', type: 'text', required: false })).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    expect(store.committed).toEqual([]);
  });

  it('a manager still makes a required field with the switch off', async () => {
    setSwitches({ addCustomFields: false });
    const { created } = await create({ label: 'Colour', type: 'text', required: true });
    expect(created).toBe(true);
  });
});

describe('updateCustomField', () => {
  it('renaming the field and an option changes only the field; items keep their values', async () => {
    expect(
      await update({
        label: 'Surface',
        options: [opt('optMatte', 'Matte'), opt('optGloss', 'High gloss')],
      }),
    ).toEqual({ version: 2, changed: true });
    expect(stored()).toMatchObject({
      label: 'Surface',
      options: [opt('optMatte', 'Matte'), opt('optGloss', 'High gloss')],
      version: 2,
    });
    itemUntouched();
    expect(audits()[0]).toMatchObject({
      action: 'custom_field.updated',
      metadata: {
        label: 'Surface',
        labelFrom: 'Finish',
        changedFields: 'label,options',
        optionsAdded: 0,
        optionsRenamed: 1,
        optionsArchived: 0,
        optionsRestored: 0,
      },
    });
  });

  it('archiving an option keeps it listed; items that use it keep it', async () => {
    await update({ options: [opt('optMatte', 'Matte'), opt('optGloss', 'Gloss', 'archived')] });
    expect(stored()).toMatchObject({
      options: [opt('optMatte', 'Matte'), opt('optGloss', 'Gloss', 'archived')],
    });
    itemUntouched();
  });

  it('an option cannot be removed, only archived', async () => {
    expect(await code(update({ options: [opt('optMatte', 'Matte')] }))).toBe('INVALID_INPUT');
    expect(store.committed).toEqual([]);
  });

  it('a new option must start active; options only on select fields', async () => {
    expect(
      await code(
        update({ options: [...fieldDoc().options, opt('optSatin', 'Satin', 'archived')] }),
      ),
    ).toBe('INVALID_INPUT');
    expect(
      await update({ options: [...fieldDoc().options, opt('optSatin', 'Satin')] }),
    ).toMatchObject({ changed: true });
    const text = Object.fromEntries(
      Object.entries(fieldDoc({ type: 'text', version: 2 })).filter(([key]) => key !== 'options'),
    );
    store.docs.set(`${base}/customFields/${ID}`, text);
    expect(await code(update({ options: [opt('optMatte', 'Matte')] }, 2))).toBe('INVALID_INPUT');
  });

  it('a label used by another field is refused; no change is no write; stale is refused', async () => {
    store.docs.set(`${base}/customFields/otherAAAAAAAAAAAAAA1`, fieldDoc({ label: 'Colour' }));
    expect(await code(update({ label: 'colour' }))).toBe('NAME_TAKEN');
    expect(await update({ label: 'Finish', required: false }, 9)).toEqual({
      version: 1,
      changed: false,
    });
    expect(await code(update({ required: true }, 2))).toBe('STALE_VERSION');
    expect(store.committed).toEqual([]);
  });

  it('an unknown ID is ENTRY_NOT_FOUND', async () => {
    expect(await code(update({ label: 'X' }, 1, 'nopeAAAAAAAAAAAAAAA1'))).toBe('ENTRY_NOT_FOUND');
  });
});

describe('archive and restore', () => {
  it('archiving keeps every item value; restoring brings the field back with them', async () => {
    expect(await setStatus('archived')).toEqual({ changed: true });
    expect(stored()).toMatchObject({ status: 'archived', version: 2 });
    itemUntouched();
    expect(await setStatus('archived')).toEqual({ changed: false });
    expect(await setStatus('active')).toEqual({ changed: true });
    expect(stored()).toMatchObject({ status: 'active', version: 3 });
    itemUntouched();
    expect(audits().map((a) => a['action'])).toEqual(
      expect.arrayContaining(['custom_field.archived', 'custom_field.restored']),
    );
  });

  it('restoring is refused at 25 active fields', async () => {
    store.docs.set(`${base}/customFields/${ID}`, fieldDoc({ status: 'archived' }));
    for (let i = 0; i < MAX_ACTIVE_CUSTOM_FIELDS; i += 1) {
      store.docs.set(
        `${base}/customFields/f${String(i).padStart(19, '0')}`,
        fieldDoc({ label: `Field ${String(i)}`, order: i }),
      );
    }
    expect(await code(setStatus('active'))).toBe('FIELD_LIMIT_REACHED');
  });
});

describe('deleteCustomField (D-210): only a field no item has a value for', () => {
  const remove = (id = ID) => deleteCustomField(context, { companyId: CID, id }, SERVER_REQ, deps);

  it('refused while an item has a value for it; nothing written', async () => {
    expect(await code(remove())).toBe('FIELD_IN_USE');
    expect(stored()).toMatchObject({ label: 'Finish', status: 'active' });
    expect(store.committed).toEqual([]);
    itemUntouched();
  });

  it('refused while an archived item has a value, and while the field is archived', async () => {
    store.docs.set(ITEM, { status: 'archived', custom: { [ID]: false } });
    store.docs.set(`${base}/customFields/${ID}`, fieldDoc({ status: 'archived' }));
    expect(await code(remove())).toBe('FIELD_IN_USE');
    expect(stored()).toBeDefined();
  });

  it('deletes an unused field, active or archived, audits it, and frees its label', async () => {
    store.docs.set(ITEM, { custom: { otherAAAAAAAAAAAAAA1: 'x' } });
    expect(await remove()).toEqual({ changed: true });
    expect(stored()).toBeUndefined();
    expect(audits()).toEqual([
      expect.objectContaining({
        action: 'custom_field.deleted',
        targetId: ID,
        metadata: { label: 'Finish', type: 'select' },
      }),
    ]);
    expect(store.docs.get(ITEM)).toEqual({ custom: { otherAAAAAAAAAAAAAA1: 'x' } });
    expect(await code(create({ label: 'finish', type: 'text', required: false }))).toBe('ok');

    store.docs.set(`${base}/customFields/${ID}`, fieldDoc({ status: 'archived' }));
    expect(await remove()).toEqual({ changed: true });
    expect(stored()).toBeUndefined();
  });

  it('an unknown ID is ENTRY_NOT_FOUND', async () => {
    expect(await code(remove('unknownAAAAAAAAAAAA1'))).toBe('ENTRY_NOT_FOUND');
  });
});

describe('createCustomField under contention (D-090)', () => {
  it('tries 10 times: nine conflicts still create once, ten give up and write nothing', async () => {
    const { aborted } = await import('../../../core/fake-firestore.testkit');
    store.beforeCommit = (attempt) => {
      if (attempt < 10) throw aborted();
    };
    await create({ label: 'Width', type: 'number', required: false });
    expect(store.attempts).toBe(10);
    const written = store.committed.length;
    expect(written).toBeGreaterThan(0);

    store.beforeCommit = () => {
      throw aborted();
    };
    store.committed.length = 0;
    await expect(create({ label: 'Depth', type: 'number', required: false })).rejects.toMatchObject(
      { code: 10 },
    );
    expect(store.attempts).toBe(10);
    expect(store.committed).toEqual([]);
    store.beforeCommit = undefined;
  });
});
