import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  addDays,
  auditEntryDocSchema,
  EMPLOYEE_SWITCH_DEFAULTS,
  isSwitchableCapability,
  resolveCapability,
  switchFor,
  zonedDayKey,
} from '@pilotbin/shared';
import { collection, deleteField, doc, getDocs, updateDoc } from 'firebase/firestore';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  OPERATION_MANIFEST,
  type OperationSpec,
} from '../../functions/src/core/operation-manifest';
import { PROBE_MANIFEST, PROBE_MARKER } from '../../functions/src/testing/probe-manifest';
import {
  asAdmin,
  COMPANY_A,
  COMPANY_B,
  COMPANY_UNKNOWN,
  createActors,
  DISPLAY_NAMES,
  FORGED_CLAIMS,
  seedMember,
  seedSubscription,
  seedTenants,
  updateMembership,
  type Actors,
} from '../support/actors';
import { clearAuth, setCustomClaims, type TestUser } from '../support/auth-emulator';
import { call, type CallResult } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';
import { inPart, partFromEnv, partOf } from '../support/parts';

/** An arrival date the server accepts: a week ahead in the seeded companies' zone (D-125). */
const NEXT_WEEK = addDays(zonedDayKey(Date.now(), 'America/Toronto'), 7);
/**
 * Tenant isolation of the callable pipeline (SECURITY §3.1, §4; TEST_STRATEGY §4–5; D-047).
 * Every company-scoped operation is listed in OPERATIONS with a valid payload; until product
 * operations are company-scoped, the test probe (D-032) stands in for them.
 */
interface Operation {
  name: string;
  /** Employees are refused under the default switches (D-135); the coverage guard checks it. */
  managerOnly: boolean;
  /** `user` is the caller, for operations whose payload names a member (e.g. themselves). */
  payload: (companyId: unknown, user?: TestUser) => Record<string, unknown>;
  /** What success looks like for this operation, for the caller's company and role. */
  ok: (companyId: string, role: string) => unknown;
}

const probeOk = (companyId: string, role: string) => ({
  status: 200,
  body: { result: expect.objectContaining({ probe: PROBE_MARKER, companyId, role }) as unknown },
});

const OPERATIONS: Operation[] = [
  {
    name: 'probeMemberRead',
    managerOnly: false,
    payload: (companyId) => ({ companyId }),
    ok: probeOk,
  },
  {
    name: 'probeManagerWrite',
    managerOnly: true,
    payload: (companyId) => ({ companyId, role: 'employee' }),
    ok: probeOk,
  },
  {
    // D-061. Manager-only; reads the plan limits, writes one audit entry when within them.
    name: 'probePlanLimit',
    managerOnly: true,
    payload: (companyId) => ({ companyId, key: 'maxMembers', current: 0 }),
    ok: probeOk,
  },
  {
    // D-066. Manager-only; consumes one unit of the company's daily invite quota.
    name: 'probeCompanyQuota',
    managerOnly: true,
    payload: (companyId) => ({ companyId }),
    ok: probeOk,
  },
  {
    // D-058. The same rename every time: the first call applies it, repeats are no-ops, so the
    // battery can call it repeatedly without version conflicts.
    name: 'updateCompany',
    managerOnly: true,
    payload: (companyId) => ({ companyId, expectedVersion: 1, changes: { name: 'Renamed Co' } }),
    ok: () => ({
      status: 200,
      body: {
        result: { version: expect.any(Number) as unknown, changed: expect.any(Boolean) as unknown },
      },
    }),
  },
];

const result = (body: unknown) => ({ status: 200, body: { result: body } });
const failure = (status: number, code: string, message: string): CallResult => ({
  status,
  body: { error: { status: code, message } },
});
/** Not a member anywhere; a well-formed uid. */
const NOBODY = 'nobodyAtAll0001';

/** D-067. Each payload is safe to repeat: a re-invite replaces, the rest are no-ops. */
const MEMBER_OPERATIONS: Operation[] = [
  {
    name: 'inviteMember',
    managerOnly: true,
    payload: (companyId) => ({ companyId, email: 'new.hire@example.com', role: 'employee' }),
    ok: () =>
      result({
        inviteId: expect.any(String) as unknown,
        token: expect.any(String) as unknown,
        expiresAt: expect.any(Number) as unknown,
      }),
  },
  {
    name: 'revokeInvite',
    managerOnly: true,
    payload: (companyId) => ({ companyId, inviteId: 'A'.repeat(20) }),
    ok: () => result({ revoked: false }),
  },
  {
    // The caller sets their own role to what it is: authorized, and a no-op.
    name: 'updateMemberRole',
    managerOnly: true,
    payload: (companyId, user) => ({ companyId, uid: user?.uid ?? NOBODY, role: 'manager' }),
    ok: () => result({ changed: false }),
  },
  {
    name: 'removeMember',
    managerOnly: true,
    payload: (companyId) => ({ companyId, uid: NOBODY }),
    ok: () => failure(404, 'NOT_FOUND', 'MEMBER_NOT_FOUND'),
  },
  {
    // Managers only (D-102); Alice and Carol are their companies' only managers.
    name: 'leaveCompany',
    managerOnly: true,
    payload: (companyId) => ({ companyId }),
    ok: () => failure(400, 'FAILED_PRECONDITION', 'LAST_MANAGER'),
  },
  {
    name: 'updateCompanySettings',
    managerOnly: true,
    payload: (companyId) => ({
      companyId,
      expectedVersion: 1,
      changes: { allowNegativeStock: true },
    }),
    ok: () =>
      result({ version: expect.any(Number) as unknown, changed: expect.any(Boolean) as unknown }),
  },
  {
    name: 'getEntitlement',
    managerOnly: false,
    payload: (companyId) => ({ companyId }),
    ok: () => result(expect.objectContaining({ accessMode: 'full' }) as unknown),
  },
  {
    // D-120. Deactivating applies once; repeats are no-ops.
    name: 'deactivateCompany',
    managerOnly: true,
    payload: (companyId) => ({ companyId }),
    ok: () => result({ status: 'deactivated', changed: expect.any(Boolean) as unknown }),
  },
  {
    // D-120. An active company: a no-op.
    name: 'reactivateCompany',
    managerOnly: true,
    payload: (companyId) => ({ companyId }),
    ok: () => result({ status: 'active', changed: false }),
  },
];
OPERATIONS.push(...MEMBER_OPERATIONS);

/** D-073. A fresh name and requestId every call; the others name an entry that doesn't exist. */
const UNKNOWN_ENTRY = 'A'.repeat(20);
/** A complete preview config (D-144): every option chosen, no default quantity mode. */
const PREVIEW_CONFIG = {
  sheetName: 'Sheet1',
  headerRow: 1,
  mapping: { name: 0, unit: 1 },
  matchKey: 'sku',
  existing: 'update',
  createNew: true,
  quantityMode: 'set',
  decimalSeparator: '.',
  unknownRefs: 'create',
};
/** One import job per company and caller, however often the battery calls (D-143). */
const IMPORT_REQUEST = '00000000-0000-4000-8000-000000000143';
const REFERENCE_OPERATIONS: Operation[] = [
  {
    // Any member may add a category (D-077); suppliers and locations are checked by kind.
    name: 'createReferenceEntry',
    managerOnly: false,
    payload: (companyId) => ({
      companyId,
      requestId: crypto.randomUUID(),
      entry: { kind: 'category', name: `Probe ${crypto.randomUUID()}` },
    }),
    ok: () => result({ id: expect.any(String) as unknown, created: true }),
  },
  {
    name: 'updateReferenceEntry',
    managerOnly: true,
    payload: (companyId) => ({
      companyId,
      kind: 'supplier',
      id: UNKNOWN_ENTRY,
      expectedVersion: 1,
      changes: { name: 'Renamed' },
    }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'archiveReferenceEntry',
    managerOnly: true,
    payload: (companyId) => ({ companyId, kind: 'location', id: UNKNOWN_ENTRY }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'restoreReferenceEntry',
    managerOnly: true,
    payload: (companyId) => ({ companyId, kind: 'category', id: UNKNOWN_ENTRY }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  // D-074. A fresh label every call; the others name a field that doesn't exist.
  {
    name: 'createCustomField',
    // Any member since D-131 (the item form's "Add custom field").
    managerOnly: false,
    payload: (companyId) => ({
      companyId,
      requestId: crypto.randomUUID(),
      field: { label: `F ${crypto.randomUUID().slice(0, 8)}`, type: 'text', required: false },
    }),
    ok: () => result({ id: expect.any(String) as unknown, created: true }),
  },
  {
    name: 'updateCustomField',
    managerOnly: true,
    payload: (companyId) => ({
      companyId,
      id: UNKNOWN_ENTRY,
      expectedVersion: 1,
      changes: { label: 'Renamed' },
    }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'archiveCustomField',
    managerOnly: true,
    payload: (companyId) => ({ companyId, id: UNKNOWN_ENTRY }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'restoreCustomField',
    managerOnly: true,
    payload: (companyId) => ({ companyId, id: UNKNOWN_ENTRY }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'deleteCustomField',
    managerOnly: true,
    payload: (companyId) => ({ companyId, id: UNKNOWN_ENTRY }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  // D-075. A fresh requestId every call (no SKU, so no clashes); the others name a missing item.
  {
    // Any member may create an item without stock levels (D-077).
    name: 'createItem',
    managerOnly: false,
    payload: (companyId) => ({
      companyId,
      requestId: crypto.randomUUID(),
      item: {
        name: 'Probe item',
        categoryId: null,
        supplierId: null,
        locationId: null,
        unit: { label: 'each' },
        precision: 0,
        quantity: 0,
        minQuantity: null,
        custom: {},
      },
    }),
    ok: () => result({ id: expect.any(String) as unknown, created: true }),
  },
  {
    name: 'updateItem',
    managerOnly: true,
    payload: (companyId) => ({
      companyId,
      id: UNKNOWN_ENTRY,
      expectedVersion: 1,
      changes: { name: 'Renamed' },
    }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'archiveItem',
    managerOnly: true,
    payload: (companyId) => ({ companyId, id: UNKNOWN_ENTRY }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'restoreItem',
    managerOnly: true,
    payload: (companyId) => ({ companyId, id: UNKNOWN_ENTRY }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  // D-083: every member adjusts stock; here on a missing item.
  {
    name: 'adjustStock',
    managerOnly: false,
    payload: (companyId) => ({
      companyId,
      itemId: UNKNOWN_ENTRY,
      requestId: crypto.randomUUID(),
      mode: 'delta',
      delta: -1,
    }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  // D-091: managers correct a movement; here a missing one.
  {
    name: 'correctMovement',
    managerOnly: true,
    payload: (companyId) => ({
      companyId,
      movementId: `mv_${UNKNOWN_ENTRY}`,
      requestId: crypto.randomUUID(),
      intendedDelta: 0,
      note: 'Isolation',
    }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  // D-093, D-109: managers send and cancel confirm requests; here on a missing item or request.
  {
    name: 'sendConfirmRequest',
    managerOnly: true,
    payload: (companyId) => ({
      companyId,
      requestId: crypto.randomUUID(),
      scope: { kind: 'items', itemIds: [UNKNOWN_ENTRY] },
      audience: { kind: 'everyone' },
      message: 'Isolation',
    }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'cancelConfirmRequest',
    managerOnly: true,
    payload: (companyId) => ({
      companyId,
      requestId: crypto.randomUUID(),
      confirmRequestId: UNKNOWN_ENTRY,
    }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  // D-125: every member reports low stock, follows up and withdraws (the service checks who);
  // managers decide not to order. Here on a missing item or report.
  {
    name: 'reportLowStock',
    managerOnly: false,
    payload: (companyId) => ({ companyId, itemId: UNKNOWN_ENTRY, requestId: crypto.randomUUID() }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'sendFollowUp',
    managerOnly: false,
    payload: (companyId) => ({
      companyId,
      purchaseRequestId: UNKNOWN_ENTRY,
      requestId: crypto.randomUUID(),
    }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'cancelPurchaseRequest',
    managerOnly: false,
    payload: (companyId) => ({
      companyId,
      purchaseRequestId: UNKNOWN_ENTRY,
      requestId: crypto.randomUUID(),
    }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'rejectPurchaseRequest',
    managerOnly: true,
    payload: (companyId) => ({
      companyId,
      purchaseRequestId: UNKNOWN_ENTRY,
      requestId: crypto.randomUUID(),
      note: 'Isolation',
    }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  // D-125, slice 2: managers order and change dates; every member receives.
  {
    name: 'markOrdered',
    managerOnly: true,
    payload: (companyId) => ({
      companyId,
      requestId: crypto.randomUUID(),
      target: { kind: 'requests', lines: [{ purchaseRequestId: UNKNOWN_ENTRY }] },
      expectedArrivalDate: NEXT_WEEK,
    }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'updateExpectedArrival',
    managerOnly: true,
    payload: (companyId) => ({
      companyId,
      purchaseRequestId: UNKNOWN_ENTRY,
      requestId: crypto.randomUUID(),
      expectedArrivalDate: NEXT_WEEK,
    }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'receiveItem',
    managerOnly: false,
    payload: (companyId) => ({
      companyId,
      purchaseRequestId: UNKNOWN_ENTRY,
      requestId: crypto.randomUUID(),
      quantity: 1,
      complete: false,
    }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  // D-094: every member adds, replaces and removes item photos; here on a missing item or
  // upload. Outsiders, removed members and forged claims are denied like everywhere else.
  {
    name: 'createUploadIntent',
    managerOnly: false,
    payload: (companyId) => ({
      companyId,
      itemId: UNKNOWN_ENTRY,
      kind: 'item_photo',
      requestId: crypto.randomUUID(),
    }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'attachItemPhoto',
    managerOnly: false,
    payload: (companyId) => ({
      companyId,
      intentId: UNKNOWN_ENTRY,
      requestId: crypto.randomUUID(),
    }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'removeItemPhoto',
    managerOnly: false,
    payload: (companyId) => ({ companyId, itemId: UNKNOWN_ENTRY, requestId: crypto.randomUUID() }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  // D-143: imports are managers only. createImportJob repeats one requestId, so every call after
  // the first returns the same job (a different one would meet the import lock).
  {
    name: 'createImportJob',
    managerOnly: true,
    payload: (companyId) => ({
      companyId,
      requestId: IMPORT_REQUEST,
      fileName: 'tenant.csv',
      sizeBytes: 100,
      kind: 'csv',
    }),
    ok: () =>
      result(
        expect.objectContaining({
          jobId: expect.stringMatching(/^[A-Za-z0-9]{20}$/) as unknown,
          status: 'uploaded',
        }),
      ),
  },
  {
    name: 'startParse',
    managerOnly: true,
    payload: (companyId) => ({ companyId, jobId: UNKNOWN_ENTRY, requestId: crypto.randomUUID() }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'cancelImport',
    managerOnly: true,
    payload: (companyId) => ({ companyId, jobId: UNKNOWN_ENTRY, requestId: crypto.randomUUID() }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  // D-144: the preview, the report and saved mappings, managers only; on a missing job here.
  {
    name: 'runPreview',
    managerOnly: true,
    payload: (companyId) => ({
      companyId,
      jobId: UNKNOWN_ENTRY,
      requestId: crypto.randomUUID(),
      config: PREVIEW_CONFIG,
    }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'downloadImportReport',
    managerOnly: true,
    payload: (companyId) => ({ companyId, jobId: UNKNOWN_ENTRY, requestId: crypto.randomUUID() }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    // D-173: the company's own file; a member of B gets only B's.
    name: 'exportData',
    managerOnly: true,
    payload: (companyId) => ({
      companyId,
      requestId: crypto.randomUUID(),
      history: 'all',
      includeArchived: true,
    }),
    ok: () =>
      result({
        fileName: expect.stringMatching(/^Pilotbin-.+\.xlsx$/) as unknown,
        contentBase64: expect.any(String) as unknown,
        itemRows: expect.any(Number) as unknown,
        historyRows: expect.any(Number) as unknown,
      }),
  },
  {
    // One requestId: every call after the first returns the same template.
    name: 'saveImportTemplate',
    managerOnly: true,
    payload: (companyId) => ({
      companyId,
      requestId: IMPORT_REQUEST,
      name: 'Supplier sheet',
      mapping: { name: 0, unit: 1 },
      headerSignature: 'h1-0123456789abcdef',
      matchKey: 'sku',
    }),
    ok: () => result({ templateId: expect.stringMatching(/^[A-Za-z0-9]{20}$/) as unknown }),
  },
  {
    name: 'deleteImportTemplate',
    managerOnly: true,
    payload: (companyId) => ({
      companyId,
      requestId: crypto.randomUUID(),
      templateId: UNKNOWN_ENTRY,
    }),
    ok: () => result({ deleted: false }),
  },
  // D-178: billing, managers only. Billing is switched off in the seed, so no Stripe call is made.
  {
    name: 'createCheckoutSession',
    managerOnly: true,
    payload: (companyId) => ({
      companyId,
      planId: 'starter',
      interval: 'month',
      currency: 'usd',
      requestId: crypto.randomUUID(),
    }),
    ok: () => failure(400, 'FAILED_PRECONDITION', 'BILLING_UNAVAILABLE'),
  },
  {
    name: 'createPortalSession',
    managerOnly: true,
    payload: (companyId) => ({ companyId }),
    ok: () => failure(400, 'FAILED_PRECONDITION', 'NO_BILLING_ACCOUNT'),
  },
  {
    name: 'getBillingPlans',
    managerOnly: true,
    payload: (companyId) => ({ companyId }),
    ok: () =>
      result({
        checkoutEnabled: false,
        lockedCurrency: null,
        // Automatic currency: from each company's saved time zone (D-178 follow-up).
        currency: expect.stringMatching(/^(usd|cad)$/) as unknown,
        plans: expect.any(Array) as unknown,
      }),
  },
  // D-180: a manager's own email choice for the company.
  {
    name: 'updateNotificationSettings',
    // D-202: any member (their own texts); the email choice stays managers' (the service).
    managerOnly: false,
    payload: (companyId) => ({ companyId, smsStockAlerts: 'off' }),
    ok: () => result({ stockAlerts: 'immediate', smsStockAlerts: 'off' }),
  },
  // D-180 §12, D-202: a person's own texts; switched off in the seed, so nothing is ever texted.
  {
    name: 'getSmsStatus',
    managerOnly: false,
    payload: (companyId) => ({ companyId }),
    ok: () =>
      result({
        available: false,
        onPlan: false,
        phone: null,
        pendingPhone: null,
        optedOut: false,
        stockAlerts: 'off',
      }),
  },
  {
    name: 'startSmsVerification',
    managerOnly: false,
    payload: (companyId) => ({ companyId, phone: '416 555 0123' }),
    ok: () => failure(400, 'FAILED_PRECONDITION', 'SMS_UNAVAILABLE'),
  },
  {
    name: 'confirmSmsVerification',
    managerOnly: false,
    payload: (companyId) => ({ companyId, code: '123456', consentVersion: 'sms-2026-11-10' }),
    ok: () => failure(400, 'FAILED_PRECONDITION', 'SMS_UNAVAILABLE'),
  },
  {
    name: 'removeSmsPhone',
    managerOnly: false,
    payload: (companyId) => ({ companyId }),
    ok: () => result({ removed: false }),
  },
  // D-202: the company's texts, managers only; off in the seed (and not on the trial plan).
  {
    name: 'getSmsAlertSettings',
    managerOnly: true,
    payload: (companyId) => ({ companyId }),
    ok: () =>
      result(
        expect.objectContaining({
          available: false,
          onPlan: false,
          enabled: false,
          mode: 'managers',
          recipients: [],
        }) as unknown,
      ),
  },
  {
    name: 'updateSmsAlertSettings',
    managerOnly: true,
    payload: (companyId) => ({ companyId, enabled: false, mode: 'managers', recipients: [] }),
    ok: () => result({ changed: expect.any(Boolean) as unknown }),
  },
  // D-153: the commit and its resume, managers only; on a missing job here.
  {
    name: 'commitImport',
    managerOnly: true,
    payload: (companyId) => ({ companyId, jobId: UNKNOWN_ENTRY, requestId: crypto.randomUUID() }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
  {
    name: 'resumeImport',
    managerOnly: true,
    payload: (companyId) => ({ companyId, jobId: UNKNOWN_ENTRY, requestId: crypto.randomUUID() }),
    ok: () => failure(404, 'NOT_FOUND', 'ENTRY_NOT_FOUND'),
  },
];
OPERATIONS.push(...REFERENCE_OPERATIONS);

/**
 * This run's part (D-088 follow-up): scripts/run-emulator-suite.mjs runs this file in parts,
 * each with fresh emulators, so no run starts a worker for every function at once. Unset, the
 * whole file runs. A test's part is a hash of its operation's name, or of the section's own name
 * below, so it never moves when others are added. The coverage guard runs in every part.
 */
const PART = partFromEnv(process.env['TENANT_ISOLATION_PART']);
const MY_OPERATIONS = OPERATIONS.filter((op) => inPart(op.name, PART));
/** The tests that aren't per operation, each run in one part by this name. */
const SECTIONS = [
  'employee switches: the switchable operations',
  'no enumeration: every denial is byte-identical',
  'roles come only from members/{uid} in the target company',
  'membership changes take effect on the very next call (same token)',
  'one user in two companies with different roles',
  'audit writer (through probeManagerWrite)',
] as const;
type Section = (typeof SECTIONS)[number];
const mine = (section: Section) => inPart(section, PART);

const DENIED: CallResult = {
  status: 403,
  body: { error: { status: 'PERMISSION_DENIED', message: 'PERMISSION_DENIED' } },
};
const INVALID: CallResult = {
  status: 400,
  body: { error: { status: 'INVALID_ARGUMENT', message: 'INVALID_INPUT' } },
};
const UNAUTHENTICATED: CallResult = {
  status: 401,
  body: { error: { status: 'UNAUTHENTICATED', message: 'UNAUTHENTICATED' } },
};

let env: RulesTestEnvironment;
let actors: Actors;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await clearAuth();
  actors = await createActors();
  await seedTenants(env, actors);
  // Company-scoped writes resolve the access mode from billing/subscription (D-059).
  await seedSubscription(env, COMPANY_A);
  await seedSubscription(env, COMPANY_B);
  // probePlanLimit reads plans/trial (D-061).
  await seedConfig(env);
});

const invoke = (op: Operation, companyId: unknown, user?: TestUser) =>
  call(op.name, op.payload(companyId, user), user?.idToken);

function ok(companyId: string, role: string) {
  return {
    status: 200,
    body: { result: expect.objectContaining({ probe: PROBE_MARKER, companyId, role }) as unknown },
  };
}

async function auditEntries(companyId: string) {
  let entries: Array<Record<string, unknown>> = [];
  await asAdmin(env, async (db) => {
    const snapshot = await getDocs(collection(db, `companies/${companyId}/auditLog`));
    entries = snapshot.docs.map((d) => d.data());
  });
  return entries;
}

describe('coverage guard', () => {
  it('lists every company-scoped operation (probe and product) in this suite', () => {
    const scoped = Object.entries({ ...OPERATION_MANIFEST, ...PROBE_MANIFEST })
      .filter(([, spec]) => 'company' in spec)
      .map(([name]) => name)
      .sort();
    expect(OPERATIONS.map((op) => op.name).sort()).toEqual(scoped);
  });

  it('marks manager-only operations exactly as the manifest capability does', () => {
    const manifest: Record<string, OperationSpec> = { ...OPERATION_MANIFEST, ...PROBE_MANIFEST };
    for (const op of OPERATIONS) {
      const capability = manifest[op.name]?.company?.capability;
      if (capability === undefined) throw new Error(`${op.name} is not company-scoped`);
      // Manager-only means employees lack the capability in the permission matrix, with the
      // company's switches at their defaults (D-135).
      expect(!resolveCapability('employee', capability, EMPLOYEE_SWITCH_DEFAULTS), op.name).toBe(
        op.managerOnly,
      );
    }
  });

  it(`every operation and section runs in exactly one part (this is part ${String(PART.index)} of ${String(PART.count)})`, () => {
    const names = [...OPERATIONS.map((op) => op.name), ...SECTIONS];
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      const parts = Array.from({ length: PART.count }, (_, i) => i + 1).filter((index) =>
        inPart(name, { index, count: PART.count }),
      );
      expect(parts, name).toEqual([partOf(name, PART.count)]);
    }
    // No part is without operations, so each part's emulators are worth starting.
    for (let index = 1; index <= PART.count; index += 1) {
      expect(
        OPERATIONS.some((op) => inPart(op.name, { index, count: PART.count })),
        `part ${String(index)}`,
      ).toBe(true);
    }
  });
});

/** The product operations an employee holds only while a company switch is on (D-135). */
const SWITCHED = OPERATIONS.flatMap((op) => {
  const capability = (OPERATION_MANIFEST as Record<string, OperationSpec>)[op.name]?.company
    ?.capability;
  return capability !== undefined && isSwitchableCapability(capability)
    ? [{ op, key: switchFor(capability) }]
    : [];
});

describe('employee switches (D-135)', () => {
  const setSwitches = (companyId: string, employees: Record<string, boolean> | null) =>
    asAdmin(env, (db) =>
      updateDoc(doc(db, 'companies', companyId), {
        'settings.employees': employees ?? deleteField(),
      }),
    );
  const setStatus = (status: 'active' | 'deactivated') =>
    asAdmin(env, (db) => updateDoc(doc(db, 'companies', COMPANY_A), { status }));
  const READ_ONLY = failure(400, 'FAILED_PRECONDITION', 'ENTITLEMENT_READ_ONLY');

  afterEach(async () => {
    await setSwitches(COMPANY_A, null);
    await setSwitches(COMPANY_B, null);
    await setStatus('active');
  });

  it.runIf(mine('employee switches: the switchable operations'))(
    'covers exactly the four switchable operations',
    () => {
      expect(SWITCHED.map(({ op, key }) => `${op.name}:${key}`).sort()).toEqual([
        'createCustomField:addCustomFields',
        'createItem:addItems',
        'receiveItem:receiveDeliveries',
        'updateItem:editItems',
      ]);
    },
  );

  describe.each(SWITCHED.filter(({ op }) => inPart(op.name, PART)))(
    '$op.name ($key)',
    ({ op, key }) => {
      it('off: Bob is denied with the same bytes as any denial; Alice (manager) is not limited', async () => {
        await setSwitches(COMPANY_A, { [key]: false });
        expect(await invoke(op, COMPANY_A, actors.bob)).toEqual(DENIED);
        expect(await invoke(op, COMPANY_A, actors.alice)).toEqual(op.ok(COMPANY_A, 'manager'));
      });

      it('on: Bob succeeds', async () => {
        await setSwitches(COMPANY_A, { [key]: true });
        expect(await invoke(op, COMPANY_A, actors.bob)).toEqual(op.ok(COMPANY_A, 'employee'));
      });

      it("another company's switch never reaches A, and A's never lets anyone into B", async () => {
        await setSwitches(COMPANY_B, { [key]: true });
        await setSwitches(COMPANY_A, { [key]: false });
        expect(await invoke(op, COMPANY_A, actors.bob)).toEqual(DENIED);
        await setSwitches(COMPANY_A, { [key]: true });
        expect(await invoke(op, COMPANY_B, actors.bob)).toEqual(DENIED);
      });

      it('read-only (deactivated): on is refused as read-only, off as a permission denial', async () => {
        await setStatus('deactivated');
        await setSwitches(COMPANY_A, { [key]: true });
        expect(await invoke(op, COMPANY_A, actors.bob)).toEqual(READ_ONLY);
        await setSwitches(COMPANY_A, { [key]: false });
        expect(await invoke(op, COMPANY_A, actors.bob)).toEqual(DENIED);
      });
    },
  );
});

describe.each(MY_OPERATIONS)('$name: who may call it', (op) => {
  it('Anon (no token) is unauthenticated', async () => {
    expect(await invoke(op, COMPANY_A)).toEqual(UNAUTHENTICATED);
  });

  it('Alice (manager of A) succeeds on A', async () => {
    expect(await invoke(op, COMPANY_A, actors.alice)).toEqual(op.ok(COMPANY_A, 'manager'));
  });

  it(`Bob (employee of A) ${op.managerOnly ? 'is denied' : 'succeeds'} on A`, async () => {
    const res = await invoke(op, COMPANY_A, actors.bob);
    expect(res).toEqual(op.managerOnly ? DENIED : op.ok(COMPANY_A, 'employee'));
  });

  it('a member of A cannot act on B, and a member of B cannot act on A', async () => {
    expect(await invoke(op, COMPANY_B, actors.alice)).toEqual(DENIED);
    expect(await invoke(op, COMPANY_B, actors.bob)).toEqual(DENIED);
    expect(await invoke(op, COMPANY_A, actors.carol)).toEqual(DENIED);
    // Carol is still fine in her own company.
    expect(await invoke(op, COMPANY_B, actors.carol)).toEqual(op.ok(COMPANY_B, 'manager'));
  });

  it('Dave (no membership) is denied on A and B', async () => {
    expect(await invoke(op, COMPANY_A, actors.dave)).toEqual(DENIED);
    expect(await invoke(op, COMPANY_B, actors.dave)).toEqual(DENIED);
  });

  it('Eve (removed from A, was a manager) is denied on A', async () => {
    expect(await invoke(op, COMPANY_A, actors.eve)).toEqual(DENIED);
  });

  it('Mallory (forged platformAdmin/role/company claims) gets exactly what Dave gets', async () => {
    for (const companyId of [COMPANY_A, COMPANY_B, COMPANY_UNKNOWN]) {
      const mallory = await invoke(op, companyId, actors.mallory);
      expect(mallory).toEqual(DENIED);
      expect(mallory).toEqual(await invoke(op, companyId, actors.dave));
    }
  });
});

describe.each(MY_OPERATIONS)('$name: the company ID is untrusted input', (op) => {
  const malformed: Array<[string, unknown]> = [
    ['empty', ''],
    ['uppercase', COMPANY_A.toUpperCase()],
    ['too short', COMPANY_A.slice(1)],
    ['too long', `${COMPANY_A}a`],
    ['padded', ` ${COMPANY_A}`],
    ['a path', `${COMPANY_A}/members/x`],
    ['traversal', '../users'],
    ['a number', 123],
    ['null', null],
    ['an array', [COMPANY_A]],
    ['an object', { id: COMPANY_A }],
  ];

  it.each(malformed)('%s → INVALID_INPUT for members and non-members alike', async (_l, value) => {
    expect(await invoke(op, value, actors.alice)).toEqual(INVALID);
    expect(await invoke(op, value, actors.dave)).toEqual(INVALID);
  });

  it('missing → INVALID_INPUT', async () => {
    const rest = Object.fromEntries(
      Object.entries(op.payload(COMPANY_A)).filter(([key]) => key !== 'companyId'),
    );
    expect(await call(op.name, rest, actors.alice.idToken)).toEqual(INVALID);
  });

  it('an unknown company is indistinguishable from an existing one the caller is not in', async () => {
    for (const user of [actors.alice, actors.bob, actors.carol, actors.dave, actors.mallory]) {
      const unknown = await invoke(op, COMPANY_UNKNOWN, user);
      expect(unknown).toEqual(DENIED);
      // Carol is not in A; everyone else here is not in B.
      const existing = await invoke(op, user === actors.carol ? COMPANY_A : COMPANY_B, user);
      expect(unknown).toEqual(existing);
    }
  });
});

describe.runIf(mine('no enumeration: every denial is byte-identical'))(
  'no enumeration: every denial is byte-identical',
  () => {
    it('not a member, removed, unknown company, wrong role, and forged claims all look the same', async () => {
      const [read, write] = OPERATIONS as [Operation, Operation];
      const denials = await Promise.all([
        invoke(read, COMPANY_A, actors.dave), // signed in, no membership
        invoke(read, COMPANY_UNKNOWN, actors.dave), // company does not exist
        invoke(read, COMPANY_A, actors.carol), // member elsewhere
        invoke(read, COMPANY_A, actors.eve), // removed
        invoke(read, COMPANY_A, actors.mallory), // forged claims
        invoke(read, COMPANY_UNKNOWN, actors.alice), // member elsewhere, unknown company
        invoke(write, COMPANY_A, actors.bob), // member, insufficient role
        invoke(write, COMPANY_B, actors.alice), // manager elsewhere
      ]);
      for (const denial of denials) expect(denial).toEqual(DENIED);
    });
  },
);

describe.runIf(mine('roles come only from members/{uid} in the target company'))(
  'roles come only from members/{uid} in the target company',
  () => {
    const [read, write] = OPERATIONS as [Operation, Operation];

    it("ignores a forged role/platformAdmin claim in Bob's own token", async () => {
      const forgedBob = await setCustomClaims(actors.bob, FORGED_CLAIMS);
      expect(await invoke(write, COMPANY_A, forgedBob)).toEqual(DENIED);
      expect(await invoke(write, COMPANY_B, forgedBob)).toEqual(DENIED);
      expect(await invoke(read, COMPANY_A, forgedBob)).toEqual(ok(COMPANY_A, 'employee'));
    });

    it('rejects a role or identity smuggled into the payload of an operation that has no such field', async () => {
      for (const extra of [
        { role: 'manager' },
        { uid: actors.alice.uid },
        { actorUid: actors.alice.uid },
        { platformAdmin: true },
        { status: 'active' },
      ]) {
        const res = await call(read.name, { companyId: COMPANY_A, ...extra }, actors.bob.idToken);
        expect(res, JSON.stringify(extra)).toEqual(INVALID);
      }
    });

    it("never treats a payload `role` field (a target role) as the caller's role", async () => {
      const asBob = await call(
        write.name,
        { companyId: COMPANY_A, role: 'manager' },
        actors.bob.idToken,
      );
      expect(asBob).toEqual(DENIED);
      const asDave = await call(
        write.name,
        { companyId: COMPANY_A, role: 'manager' },
        actors.dave.idToken,
      );
      expect(asDave).toEqual(DENIED);
      // And it cannot demote the caller either: Alice stays a manager.
      const asAlice = await call(
        write.name,
        { companyId: COMPANY_A, role: 'employee' },
        actors.alice.idToken,
      );
      expect(asAlice).toEqual(ok(COMPANY_A, 'manager'));
    });
  },
);

describe.runIf(mine('membership changes take effect on the very next call (same token)'))(
  'membership changes take effect on the very next call (same token)',
  () => {
    const [read, write] = OPERATIONS as [Operation, Operation];

    it('a removed member loses access immediately', async () => {
      expect(await invoke(read, COMPANY_A, actors.bob)).toEqual(ok(COMPANY_A, 'employee'));
      await updateMembership(env, COMPANY_A, actors.bob, { status: 'removed' });
      expect(await invoke(read, COMPANY_A, actors.bob)).toEqual(DENIED);
    });

    it('a demoted manager loses manager operations immediately', async () => {
      expect(await invoke(write, COMPANY_A, actors.alice)).toEqual(ok(COMPANY_A, 'manager'));
      await updateMembership(env, COMPANY_A, actors.alice, { role: 'employee' });
      expect(await invoke(write, COMPANY_A, actors.alice)).toEqual(DENIED);
      expect(await invoke(read, COMPANY_A, actors.alice)).toEqual(ok(COMPANY_A, 'employee'));
    });

    it('a re-activated member regains access (status is read each time, not cached)', async () => {
      await updateMembership(env, COMPANY_A, actors.eve, { status: 'active' });
      expect(await invoke(read, COMPANY_A, actors.eve)).toEqual(ok(COMPANY_A, 'manager'));
    });
  },
);

describe.runIf(mine('one user in two companies with different roles'))(
  'one user in two companies with different roles',
  () => {
    const [read, write] = OPERATIONS as [Operation, Operation];

    beforeEach(async () => {
      // Alice: manager of A (canonical) and employee of B.
      await asAdmin(env, (db) =>
        seedMember(db, COMPANY_B, actors.alice, DISPLAY_NAMES.alice, 'employee'),
      );
    });

    it('evaluates the role per company', async () => {
      expect(await invoke(write, COMPANY_A, actors.alice)).toEqual(ok(COMPANY_A, 'manager'));
      expect(await invoke(write, COMPANY_B, actors.alice)).toEqual(DENIED);
      expect(await invoke(read, COMPANY_B, actors.alice)).toEqual(ok(COMPANY_B, 'employee'));
      expect(await invoke(read, COMPANY_A, actors.alice)).toEqual(ok(COMPANY_A, 'manager'));
    });

    it('removal from one company leaves the other untouched', async () => {
      await updateMembership(env, COMPANY_A, actors.alice, { status: 'removed' });
      expect(await invoke(read, COMPANY_A, actors.alice)).toEqual(DENIED);
      expect(await invoke(read, COMPANY_B, actors.alice)).toEqual(ok(COMPANY_B, 'employee'));
    });

    it('writes land only in the company that authorized them', async () => {
      await invoke(write, COMPANY_A, actors.alice);
      expect(await auditEntries(COMPANY_A)).toHaveLength(1);
      expect(await auditEntries(COMPANY_B)).toHaveLength(0);
    });
  },
);

describe.runIf(mine('audit writer (through probeManagerWrite)'))(
  'audit writer (through probeManagerWrite)',
  () => {
    const write = OPERATIONS[1] as Operation;

    it('writes one schema-valid entry in the caller’s company, actor from the server', async () => {
      const res = await invoke(write, COMPANY_A, actors.alice);
      const auditId = (res.body.result as { auditId: string }).auditId;
      const entries = await auditEntries(COMPANY_A);
      expect(entries).toHaveLength(1);
      const [entry] = entries;
      expect(auditEntryDocSchema.safeParse(entry).success).toBe(true);
      expect(entry).toMatchObject({
        action: 'probe.write',
        actorType: 'user',
        actorUid: actors.alice.uid,
        actorName: DISPLAY_NAMES.alice,
        targetType: 'member',
        metadata: { targetRole: 'employee' },
      });
      expect(typeof auditId).toBe('string');
      expect(await auditEntries(COMPANY_B)).toHaveLength(0);
    });

    it('no denied call writes anything, in any company', async () => {
      await Promise.all([
        invoke(write, COMPANY_A, actors.bob),
        invoke(write, COMPANY_A, actors.carol),
        invoke(write, COMPANY_A, actors.dave),
        invoke(write, COMPANY_A, actors.eve),
        invoke(write, COMPANY_A, actors.mallory),
        invoke(write, COMPANY_B, actors.alice),
        invoke(write, COMPANY_UNKNOWN, actors.alice),
        invoke(write, COMPANY_A),
      ]);
      for (const companyId of [COMPANY_A, COMPANY_B, COMPANY_UNKNOWN]) {
        expect(await auditEntries(companyId), companyId).toHaveLength(0);
      }
    });
  },
);
