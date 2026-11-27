import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { addDays, zonedDayKey, type AccessMode, type OperationClass } from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, Timestamp, updateDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { OPERATION_MANIFEST } from '../../functions/src/core/operation-manifest';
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

/** An arrival date the server accepts: a week ahead in the seeded companies' zone (D-125). */
const NEXT_WEEK = addDays(zonedDayKey(Date.now(), 'America/Toronto'), 7);
/**
 * The entitlement contract over the whole operation manifest (IMPLEMENTATION_PLAN Phase 2 "Tests
 * required"; D-059): every company-scoped operation, called by a manager of the company over the
 * real wire, in each access mode, behaves exactly as its declared class says (ALLOWED_IN below):
 * allowed, or refused with ENTITLEMENT_READ_ONLY / ENTITLEMENT_BLOCKED and nothing written.
 * A new company-scoped operation without an input below fails the guard test.
 */
let env: RulesTestEnvironment;
let actors: Actors;

type Manifest = typeof OPERATION_MANIFEST;
type OperationName = keyof Manifest;
const companyScoped = (Object.keys(OPERATION_MANIFEST) as OperationName[]).filter(
  (name) => 'company' in OPERATION_MANIFEST[name],
);

/** A valid input for each company-scoped operation, so the call reaches the entitlement step. */
const INPUTS: Record<string, () => unknown> = {
  updateCompany: () => ({
    companyId: COMPANY_A,
    expectedVersion: 1,
    changes: { name: 'Contract Co' },
  }),
  updateCompanySettings: () => ({
    companyId: COMPANY_A,
    expectedVersion: 1,
    changes: { allowNegativeStock: true },
  }),
  inviteMember: () => ({ companyId: COMPANY_A, email: 'contract@example.com', role: 'employee' }),
  revokeInvite: () => ({ companyId: COMPANY_A, inviteId: 'contractInvite000001' }),
  updateMemberRole: () => ({ companyId: COMPANY_A, uid: actors.bob.uid, role: 'manager' }),
  removeMember: () => ({ companyId: COMPANY_A, uid: actors.bob.uid }),
  leaveCompany: () => ({ companyId: COMPANY_A }),
  getEntitlement: () => ({ companyId: COMPANY_A }),
  deactivateCompany: () => ({ companyId: COMPANY_A }),
  reactivateCompany: () => ({ companyId: COMPANY_A }),
  createReferenceEntry: () => ({
    companyId: COMPANY_A,
    requestId: crypto.randomUUID(),
    entry: { kind: 'category', name: 'Contract category' },
  }),
  updateReferenceEntry: () => ({
    companyId: COMPANY_A,
    kind: 'supplier',
    id: 'contractEntry0000001',
    expectedVersion: 1,
    changes: { name: 'Contract supplier' },
  }),
  archiveReferenceEntry: () => ({
    companyId: COMPANY_A,
    kind: 'location',
    id: 'contractEntry0000001',
  }),
  restoreReferenceEntry: () => ({
    companyId: COMPANY_A,
    kind: 'category',
    id: 'contractEntry0000001',
  }),
  createCustomField: () => ({
    companyId: COMPANY_A,
    requestId: crypto.randomUUID(),
    field: { label: 'Contract field', type: 'boolean', required: false },
  }),
  updateCustomField: () => ({
    companyId: COMPANY_A,
    id: 'contractEntry0000001',
    expectedVersion: 1,
    changes: { label: 'Contract field' },
  }),
  archiveCustomField: () => ({ companyId: COMPANY_A, id: 'contractEntry0000001' }),
  restoreCustomField: () => ({ companyId: COMPANY_A, id: 'contractEntry0000001' }),
  deleteCustomField: () => ({ companyId: COMPANY_A, id: 'contractEntry0000001' }),
  createItem: () => ({
    companyId: COMPANY_A,
    requestId: crypto.randomUUID(),
    item: {
      name: 'Contract item',
      categoryId: null,
      supplierId: null,
      locationId: null,
      unit: { label: 'each' },
      precision: 0,
      quantity: 1,
      minQuantity: null,
      custom: {},
    },
  }),
  updateItem: () => ({
    companyId: COMPANY_A,
    id: 'contractEntry0000001',
    expectedVersion: 1,
    changes: { name: 'Contract item' },
  }),
  archiveItem: () => ({ companyId: COMPANY_A, id: 'contractEntry0000001' }),
  restoreItem: () => ({ companyId: COMPANY_A, id: 'contractEntry0000001' }),
  adjustStock: () => ({
    companyId: COMPANY_A,
    itemId: 'contractEntry0000001',
    requestId: crypto.randomUUID(),
    mode: 'delta',
    delta: -1,
  }),
  correctMovement: () => ({
    companyId: COMPANY_A,
    movementId: `mv_${'C'.repeat(20)}`,
    requestId: crypto.randomUUID(),
    intendedDelta: 0,
    note: 'Contract',
  }),
  createUploadIntent: () => ({
    companyId: COMPANY_A,
    itemId: 'contractEntry0000001',
    kind: 'item_photo',
    requestId: crypto.randomUUID(),
  }),
  attachItemPhoto: () => ({
    companyId: COMPANY_A,
    intentId: 'contractEntry0000001',
    requestId: crypto.randomUUID(),
  }),
  removeItemPhoto: () => ({
    companyId: COMPANY_A,
    itemId: 'contractEntry0000001',
    requestId: crypto.randomUUID(),
  }),
  sendConfirmRequest: () => ({
    companyId: COMPANY_A,
    requestId: crypto.randomUUID(),
    scope: { kind: 'items', itemIds: ['contractEntry0000001'] },
    audience: { kind: 'everyone' },
    message: 'Please confirm quantity.',
  }),
  cancelConfirmRequest: () => ({
    companyId: COMPANY_A,
    requestId: crypto.randomUUID(),
    confirmRequestId: 'contractEntry0000001',
  }),
  reportLowStock: () => ({
    companyId: COMPANY_A,
    itemId: 'contractEntry0000001',
    requestId: crypto.randomUUID(),
  }),
  sendFollowUp: () => ({
    companyId: COMPANY_A,
    purchaseRequestId: 'contractEntry0000001',
    requestId: crypto.randomUUID(),
  }),
  cancelPurchaseRequest: () => ({
    companyId: COMPANY_A,
    purchaseRequestId: 'contractEntry0000001',
    requestId: crypto.randomUUID(),
  }),
  rejectPurchaseRequest: () => ({
    companyId: COMPANY_A,
    purchaseRequestId: 'contractEntry0000001',
    requestId: crypto.randomUUID(),
    note: 'Contract',
  }),
  markOrdered: () => ({
    companyId: COMPANY_A,
    requestId: crypto.randomUUID(),
    target: { kind: 'requests', lines: [{ purchaseRequestId: 'contractEntry0000001' }] },
    expectedArrivalDate: NEXT_WEEK,
  }),
  updateExpectedArrival: () => ({
    companyId: COMPANY_A,
    purchaseRequestId: 'contractEntry0000001',
    requestId: crypto.randomUUID(),
    expectedArrivalDate: NEXT_WEEK,
  }),
  receiveItem: () => ({
    companyId: COMPANY_A,
    purchaseRequestId: 'contractEntry0000001',
    requestId: crypto.randomUUID(),
    quantity: 1,
    complete: false,
  }),
  // D-143: import upload and parse.
  createImportJob: () => ({
    companyId: COMPANY_A,
    requestId: crypto.randomUUID(),
    fileName: 'contract.xlsx',
    sizeBytes: 100,
    kind: 'xlsx',
  }),
  startParse: () => ({
    companyId: COMPANY_A,
    jobId: 'contractEntry0000001',
    requestId: crypto.randomUUID(),
  }),
  cancelImport: () => ({
    companyId: COMPANY_A,
    jobId: 'contractEntry0000001',
    requestId: crypto.randomUUID(),
  }),
  // D-144: the preview, the report (class read) and saved mappings.
  runPreview: () => ({
    companyId: COMPANY_A,
    jobId: 'contractEntry0000001',
    requestId: crypto.randomUUID(),
    config: {
      sheetName: 'Sheet1',
      headerRow: 1,
      mapping: { name: 0, unit: 1 },
      matchKey: 'sku',
      existing: 'update',
      createNew: true,
      quantityMode: 'set',
      decimalSeparator: '.',
      unknownRefs: 'create',
    },
  }),
  downloadImportReport: () => ({
    companyId: COMPANY_A,
    jobId: 'contractEntry0000001',
    requestId: crypto.randomUUID(),
  }),
  exportData: () => ({
    companyId: COMPANY_A,
    requestId: crypto.randomUUID(),
    history: '30d',
    includeArchived: false,
  }),
  // D-178: billing (switched off in the seed, so no Stripe call); class billing.
  createCheckoutSession: () => ({
    companyId: COMPANY_A,
    planId: 'starter',
    interval: 'month',
    currency: 'usd',
    requestId: crypto.randomUUID(),
  }),
  createPortalSession: () => ({ companyId: COMPANY_A }),
  getBillingPlans: () => ({ companyId: COMPANY_A }),
  // D-180: a manager's own email choice; class account.
  updateNotificationSettings: () => ({ companyId: COMPANY_A, stockAlerts: 'off' }),
  // D-180 §12: texts, class account (switched off in the seed: SMS_UNAVAILABLE, never a text).
  getSmsStatus: () => ({ companyId: COMPANY_A }),
  startSmsVerification: () => ({ companyId: COMPANY_A, phone: '416 555 0123' }),
  confirmSmsVerification: () => ({
    companyId: COMPANY_A,
    code: '123456',
    consentVersion: 'sms-2026-11-10',
  }),
  removeSmsPhone: () => ({ companyId: COMPANY_A }),
  // D-202: the company's texts; class account (turning them off works in every mode).
  getSmsAlertSettings: () => ({ companyId: COMPANY_A }),
  updateSmsAlertSettings: () => ({
    companyId: COMPANY_A,
    enabled: false,
    mode: 'managers',
    recipients: [],
  }),
  saveImportTemplate: () => ({
    companyId: COMPANY_A,
    requestId: crypto.randomUUID(),
    name: 'Contract mapping',
    mapping: { name: 0, unit: 1 },
    headerSignature: 'h1-0123456789abcdef',
    matchKey: 'sku',
  }),
  deleteImportTemplate: () => ({
    companyId: COMPANY_A,
    requestId: crypto.randomUUID(),
    templateId: 'contractEntry0000001',
  }),
  // D-153: the commit and its resume.
  commitImport: () => ({
    companyId: COMPANY_A,
    jobId: 'contractEntry0000001',
    requestId: crypto.randomUUID(),
  }),
  resumeImport: () => ({
    companyId: COMPANY_A,
    jobId: 'contractEntry0000001',
    requestId: crypto.randomUUID(),
  }),
};

/** How each mode is reached: the subscription, as billing or an operator would leave it. */
const MODES: Record<AccessMode, Record<string, unknown>> = {
  full: { trialEndsAt: Timestamp.fromMillis(Date.now() + 10 * 86_400_000) },
  read_only: {
    status: 'trial_expired',
    trialEndsAt: Timestamp.fromMillis(Date.now() - 86_400_000),
  },
  blocked: { status: 'suspended' },
};
/**
 * The modes each class runs in, written out here on purpose (ARCHITECTURE §7.3, D-059, D-067
 * decision 1) rather than read from CLASS_ACCESS, so a wrong change to the policy fails this test.
 */
const ALLOWED_IN: Record<OperationClass, readonly AccessMode[]> = {
  read: ['full', 'read_only'],
  write: ['full'],
  billing: ['full', 'read_only'],
  export: ['full', 'read_only', 'blocked'],
  account: ['full', 'read_only', 'blocked'],
  lifecycle: ['full', 'read_only'],
};
const REFUSAL: Record<AccessMode, string | null> = {
  full: null,
  read_only: 'ENTITLEMENT_READ_ONLY',
  blocked: 'ENTITLEMENT_BLOCKED',
};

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

async function snapshot() {
  let state = '';
  await asAdmin(env, async (db) => {
    const company = (await getDoc(doc(db, `companies/${COMPANY_A}`))).data();
    const members = (await getDocs(collection(db, `companies/${COMPANY_A}/members`))).docs.map(
      (d) => d.data(),
    );
    const invites = (await getDocs(collection(db, `companies/${COMPANY_A}/invites`))).size;
    const audit = (await getDocs(collection(db, `companies/${COMPANY_A}/auditLog`))).size;
    const reference = await Promise.all(
      [
        'categories',
        'suppliers',
        'locations',
        'uniq',
        'customFields',
        'items',
        'stockMovements',
        'events',
        'meta',
        'purchaseRequests',
        'importJobs',
        'uploadIntents',
        'importTemplates',
      ].map(async (name) => (await getDocs(collection(db, `companies/${COMPANY_A}/${name}`))).size),
    );
    state = JSON.stringify({ company, members, invites, audit, reference });
  });
  return state;
}

describe('the contract covers the whole manifest', () => {
  it('every company-scoped operation has an input here', () => {
    expect(Object.keys(INPUTS).sort()).toEqual([...companyScoped].sort());
  });

  it('every operation that is not company-scoped is account class (no company, no access mode)', () => {
    for (const name of Object.keys(OPERATION_MANIFEST) as OperationName[]) {
      if (companyScoped.includes(name)) continue;
      expect(OPERATION_MANIFEST[name].operationClass, name).toBe('account');
    }
  });
});

const cases = companyScoped.flatMap((name) =>
  (Object.keys(MODES) as AccessMode[]).map((mode) => [name, mode] as const),
);

describe.each(cases)('%s in %s mode', (name, mode) => {
  beforeEach(async () => {
    await env.clearFirestore();
    await seedConfig(env);
    await seedTenants(env, actors);
    await seedSubscription(env, COMPANY_A, MODES[mode]);
  });

  const operationClass = OPERATION_MANIFEST[name].operationClass;
  const allowed = ALLOWED_IN[operationClass].includes(mode);

  it(
    allowed
      ? `${operationClass}: passes the entitlement step`
      : `${operationClass}: refused with ${String(REFUSAL[mode])}, nothing written`,
    async () => {
      const before = await snapshot();
      const input = INPUTS[name];
      if (input === undefined) throw new Error(`no input for ${name}`);
      const res = await call(name, input(), actors.alice.idToken);
      const code = res.body.error?.message;
      if (allowed) {
        // Allowed by the access mode: any answer but an entitlement refusal (the operation may
        // still refuse for its own reasons, e.g. LAST_MANAGER or RECENT_SIGN_IN_REQUIRED).
        expect(code ?? 'ok').not.toMatch(/^ENTITLEMENT_/);
      } else {
        expect(code).toBe(REFUSAL[mode]);
        expect(await snapshot()).toBe(before);
      }
    },
  );
});

/**
 * A deactivated company (D-120) is read-only whatever its subscription says: with a running
 * trial, every operation behaves as in read-only mode.
 */
describe.each(companyScoped)('%s in a deactivated company (D-120)', (name) => {
  beforeEach(async () => {
    await env.clearFirestore();
    await seedConfig(env);
    await seedTenants(env, actors);
    await seedSubscription(env, COMPANY_A, MODES.full);
    await asAdmin(env, async (db) => {
      await updateDoc(doc(db, `companies/${COMPANY_A}`), {
        status: 'deactivated',
        deactivation: { by: actors.alice.uid, at: Timestamp.now() },
      });
    });
  });

  const operationClass = OPERATION_MANIFEST[name].operationClass;
  const allowed = ALLOWED_IN[operationClass].includes('read_only');

  it(
    allowed
      ? `${operationClass}: passes the entitlement step`
      : `${operationClass}: refused with ENTITLEMENT_READ_ONLY, nothing written`,
    async () => {
      const before = await snapshot();
      const input = INPUTS[name];
      if (input === undefined) throw new Error(`no input for ${name}`);
      const res = await call(name, input(), actors.alice.idToken);
      const code = res.body.error?.message;
      if (allowed) {
        expect(code ?? 'ok').not.toMatch(/^ENTITLEMENT_/);
      } else {
        expect(code).toBe('ENTITLEMENT_READ_ONLY');
        expect(await snapshot()).toBe(before);
      }
    },
  );
});
