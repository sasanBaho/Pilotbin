import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

/** Saved mappings (D-133 §5.3; D-144) against the in-memory Firestore. */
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

import { fixedClock, IMPORT_MAX_TEMPLATES } from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';

import { writeAudit } from '../../../core/audit';
import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { deleteImportTemplate, saveImportTemplate, type TemplateDeps } from './templates';

const CID = '0123456789abcdef0123456789abcdef';
const base = `companies/${CID}`;
const NOW = new Date('2026-11-02T12:00:00Z');
const ts = (ms: number) => Timestamp.fromMillis(ms);
const context = (uid: string, role: 'manager' | 'employee') =>
  ({
    companyId: CID,
    uid,
    role,
    capability: 'import_data',
    displayName: uid,
  }) as unknown as CompanyContext;
const alice = context('alice', 'manager');
const bob = context('bob', 'employee');
const deps: TemplateDeps = { clock: fixedClock(NOW), writeAudit };
const SIGNATURE = 'h1-0123456789abcdef';
let requests = 0;
const nextReq = () => `20000000-0000-4000-8000-${String((requests += 1)).padStart(12, '0')}`;

const save = (
  name: string,
  extra: Record<string, unknown> = {},
  who = alice,
  requestId = nextReq(),
) =>
  saveImportTemplate(
    who,
    {
      companyId: CID,
      requestId,
      name,
      mapping: { name: 0, unit: 3 },
      headerSignature: SIGNATURE,
      matchKey: 'sku',
      ...extra,
    } as never,
    deps,
  );
const failure = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  throw new Error('expected a refusal');
};
const templates = () =>
  [...store.docs.entries()]
    .filter(([p]) => p.startsWith(`${base}/importTemplates/`))
    .map(([, d]) => d);
const audits = () =>
  [...store.docs.entries()]
    .filter(([p]) => p.startsWith(`${base}/auditLog/`))
    .map(([, d]) => d['action']);

beforeEach(() => {
  store.docs.clear();
  store.committed.length = 0;
  for (const [uid, role] of [
    ['alice', 'manager'],
    ['bob', 'employee'],
  ] as const) {
    store.docs.set(`${base}/members/${uid}`, { uid, role, status: 'active', displayName: uid });
  }
  store.docs.set(base, {
    name: 'Maple Hardware',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts(0),
    settings: {
      units: [{ label: 'box', precision: 0 }],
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
    trialEndsAt: ts(NOW.getTime() + 86_400_000),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(0),
    version: 1,
  });
});

describe('saveImportTemplate (§5.3)', () => {
  it('saves a mapping with its signature and match key, never a quantity mode; audited', async () => {
    const { templateId } = await save(' Supplier sheet ');
    expect(store.docs.get(`${base}/importTemplates/${templateId}`)).toMatchObject({
      name: 'Supplier sheet',
      nameLower: 'supplier sheet',
      mapping: { name: 0, unit: 3 },
      headerSignature: SIGNATURE,
      matchKey: 'sku',
      createdBy: 'alice',
    });
    expect(Object.keys(templates()[0] ?? {})).not.toContain('quantityMode');
    expect(audits()).toEqual(['import.template_saved']);
  });

  it('a retry with the same requestId returns the same template, written once', async () => {
    const requestId = nextReq();
    const first = await save('Supplier sheet', {}, alice, requestId);
    expect(await save('Supplier sheet', {}, alice, requestId)).toEqual(first);
    expect(templates()).toHaveLength(1);
    expect(audits()).toHaveLength(1);
  });

  it('names are unique ignoring case', async () => {
    await save('Supplier sheet');
    expect(await failure(save('SUPPLIER  sheet'))).toBe('NAME_TAKEN');
  });

  it(`at most ${String(IMPORT_MAX_TEMPLATES)}: the next is TEMPLATE_LIMIT_REACHED`, async () => {
    for (let i = 0; i < IMPORT_MAX_TEMPLATES; i += 1) await save(`Mapping ${String(i)}`);
    expect(await failure(save('One more'))).toBe('TEMPLATE_LIMIT_REACHED');
    expect(templates()).toHaveLength(IMPORT_MAX_TEMPLATES);
  });

  it('renames and remaps a saved one by its ID, even at the limit', async () => {
    const { templateId } = await save('Supplier sheet');
    for (let i = 1; i < IMPORT_MAX_TEMPLATES; i += 1) await save(`Mapping ${String(i)}`);
    await save('Supplier sheet v2', { templateId, mapping: { name: 1, unit: 2 } });
    expect(store.docs.get(`${base}/importTemplates/${templateId}`)).toMatchObject({
      name: 'Supplier sheet v2',
      mapping: { name: 1, unit: 2 },
      createdBy: 'alice',
    });
    expect(await failure(save('X', { templateId: 'tplZZZZZZZZZZZZZZZZ9' }))).toBe(
      'ENTRY_NOT_FOUND',
    );
  });

  it('an employee is refused, and nothing is written', async () => {
    expect(await failure(save('Mine', {}, bob))).toBe('PERMISSION_DENIED');
    expect(templates()).toHaveLength(0);
  });
});

describe('deleteImportTemplate', () => {
  it('deletes it (audited); again is deleted: false, not audited', async () => {
    const { templateId } = await save('Supplier sheet');
    const input = { companyId: CID, requestId: nextReq(), templateId } as never;
    expect(await deleteImportTemplate(alice, input, deps)).toEqual({ deleted: true });
    expect(await deleteImportTemplate(alice, input, deps)).toEqual({ deleted: false });
    expect(templates()).toHaveLength(0);
    expect(audits()).toEqual(['import.template_saved', 'import.template_deleted']);
  });

  it('an employee is refused', async () => {
    const { templateId } = await save('Supplier sheet');
    expect(
      await failure(
        deleteImportTemplate(bob, { companyId: CID, requestId: nextReq(), templateId }, deps),
      ),
    ).toBe('PERMISSION_DENIED');
    expect(templates()).toHaveLength(1);
  });
});
