#!/usr/bin/env node
// Cloud check for the Phase 3 rollout (D-081): CLOUD_DEV_RUNBOOK §13, automated.
//
//   node scripts/operator/dist/cloud-check-items.mjs --project pilotbin-dev
//
// Runs only against pilotbin-dev, with the owner's Application Default Credentials, real ID
// tokens and a real App Check token. It creates three throwaway accounts (a manager, an employee
// who joins by invite, and an outsider with a company of their own) and two companies, then
// checks the items callables, the item list queries under the real composite indexes and rules
// (over the Firestore REST API, as the app's members would read), the initial stock movement,
// the item limit under a race, refusals for an outsider and for forged ID tokens, an employee's
// refused read of the member list (D-096), an employee's refused leaveCompany (D-102) and
// createCompany (D-106), the confirm-request flow at exactly 200 items (D-093, D-109), who may
// read a request and its sends' audience checks (D-111), an answer's counted part in Usage
// (D-109), a field on some items and required with it refused (D-115), adjustStock
// from two users at once (D-083), a manager correcting an employee's change (D-091), and one
// forced integrityCheck run that must report a drift seeded in its own company and nothing else
// there (D-092; the job only reads). It deletes everything it made, even when a check fails.
//
// Input:
// - APP_CHECK_DEBUG_TOKEN: an App Check debug token registered for the web app (runbook §9).
// - NEXT_PUBLIC_FIREBASE_API_KEY, NEXT_PUBLIC_FIREBASE_APP_ID: the public web config, as in
//   apps/web/.env.cloud.local (source that file).
// - The password for the throwaway accounts, typed at a hidden prompt (twice).
//
// Output: one `PASS <check>` or `FAIL <check> (<detail>)` line per check. Details come only from
// scripts/lib/check-detail.mjs. Exit 0 only when every check passed. Two kinds of extra lines,
// which do name test companies' IDs and the throwaway accounts' emails (owner, D-113): first,
// leftovers of earlier runs (`WOULD DELETE leftover …`, or `DELETED leftover …` with
// --sweep-leftovers); last, after a failed cleanup, what this run left (`LEFT BEHIND …`).
import { randomUUID } from 'node:crypto';

import {
  allItemListShapes,
  categoryDocSchema,
  chipsFor,
  FUNCTIONS_REGION,
  historyPlan,
  ITEM_COUNT_KINDS,
  itemCountWhere,
  itemDocSchema,
  itemListRequestSchema,
  lowStockListSpec,
  itemQuerySpecs,
  locationDocSchema,
  memberDocSchema,
  mergeSearchPage,
  nameKey,
  type CompanyId,
  type SourcePlan,
} from '@pilotbin/shared';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

import {
  countDetail,
  exceptionDetail,
  failLine,
  fixedDetail,
  responseDetail,
  stepOf,
} from '../../../scripts/lib/check-detail.mjs';
import { jobCompanyCollection, jobCompanyDoc } from '../core/repo';
import {
  askPassword,
  CHECK_PROJECT,
  guard,
  postJson,
  say,
  sleep,
  type Response,
} from './cloud-check-common';
import {
  forgedTokens,
  historyQueryBody,
  audienceByIdBody,
  audienceListBody,
  audienceSumBody,
  itemCountBody,
  openRequestsBody,
  readAggregationResponse,
  recentMovementsBody,
  readQueryResponse,
  readSumResponse,
  runQueryBody,
  stringField,
  usageAggregationBody,
} from './firestore-rest';
import { historyVerdict, type HistoryRun } from './history-check-rules';
import { deriveCompanyId } from '../features/company/service/company-id';
import { audienceFlowVerdict, confirmFlowVerdict, type AudienceRead } from './confirm-check-rules';
import {
  employeeCreateVerdict,
  employeeLeaveVerdict,
  memberListVerdict,
} from './member-check-rules';
import { sweepOrList } from './check-sweep';
import { leftBehindLines, type Leftovers } from './check-sweep-rules';
import { countedUsageVerdict, usageVerdict } from './usage-check-rules';
import { someFieldVerdict } from './custom-field-check-rules';
import { createdLinkVerdict, refusedVerdict } from './order-link-check-rules';
import { Refusal } from './guards';
import { integrityVerdict, parseIntegrityLogs, type IntegrityVerdict } from './integrity-runs';
import { isTransient, MAX_POLL_MS, MIN_POLL_MS } from './sweep-runs';

const PROJECT = CHECK_PROJECT;
const FUNCTIONS = `https://${FUNCTIONS_REGION}-${PROJECT}.cloudfunctions.net`;
const IDENTITY = 'https://identitytoolkit.googleapis.com/v1';
const FIRESTORE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const RACE_ROUNDS = 3;
/** The stock race: from 20, two users each use 1 six times, crossing the minimum of 10. */
const STOCK_START = 20;
const STOCK_MIN = 10;
const STOCK_USES = 6;
const INTEGRITY_JOB = `projects/${PROJECT}/locations/${FUNCTIONS_REGION}/jobs/firebase-schedule-integrityCheck-${FUNCTIONS_REGION}`;
/** The forced run waits a minute for its second look; log lines can take another minute or more. */
const INTEGRITY_WAIT_MS = 8 * 60 * 1000;

/** The checks, in the order they run; each prints exactly one PASS or FAIL line. */
export const CHECKS = {
  setup: 'setup: App Check token, three accounts, two companies, an employee by invite',
  create:
    'a manager and an employee create items; the employee sets stock levels (on by default, D-131, D-135)',
  sku: 'SKU clash: a live SKU is SKU_TAKEN, an archived one SKU_TAKEN_ARCHIVED, in any case',
  lists:
    'list queries as the employee: name, quantity and updated sorts, a facet, low stock, archived, a search with both branches',
  shapes:
    "every list shape the app can ask for, and the dashboard's counts and lists (D-116, D-117), run under the real indexes",
  movement:
    'the initial movement exists; members read it; no client creates, updates or deletes one',
  race: 'two parallel creates at the item limit, three rounds: exactly one wins each round',
  count: 'itemCount equals the active items',
  outsider: 'a member of another company reads no item, list or movement',
  forged: 'forged ID tokens (rewritten claims, or unsigned) read nothing',
  members:
    "the member list (D-096): an employee reads their own member document, not the manager's, and cannot list; the manager lists",
  orderLinkCreate:
    'order link (D-097): an employee creates an item with a valid link; it is stored normalised, and the audit says only "added"',
  orderLinkUnsafe:
    "order link: a javascript: link is refused (INVALID_INPUT) on create and on a manager's edit; nothing is written",
  orderLinkEmployee:
    "order link: an employee changing or clearing an item's link is refused (PERMISSION_DENIED); it is unchanged",
  stock:
    'adjustStock from two users at once: the exact quantity, one unbroken movement chain, one low-stock event at the crossing, a note on its movement only',
  correct:
    'correctMovement: an employee is refused; a manager corrects an employee change once, a retry changes nothing, a second correction is ALREADY_CORRECTED; the quantity matches',
  history:
    "History's filters (D-100): every chip, Only mine and a date range run under the real indexes; the employee is refused the audit shapes",
  usage:
    "Usage (D-101): the item page's sums under the real index, as the employee, equal what the check did: the stock race's 12 used, the correction's used 5 → 3",
  leave:
    'leaveCompany (D-102): an employee is refused (PERMISSION_DENIED) and stays an active member',
  employeeCreate:
    'createCompany (D-106): an employee-only account is refused (PERMISSION_DENIED); no company is made',
  confirmFlow:
    'confirm requests (D-093, D-109): 201 in a location refused; exactly 200 in a category sent without touching updatedAt or version; the employee answers one; the manager cancels the rest',
  confirmAudience:
    "who is asked (D-111): a request to the manager only, which the employee can neither get nor list; the employee's two lists, the banner sums and the item page's query under the real indexes and rules; a removed account refused (MEMBER_NOT_FOUND), nothing written",
  countedUsage:
    "Usage's counted part (D-109): an employee receives 10, then answers a request by counting 7; as the employee, Used 3 (inside it, not added), Received 10, of which counted 3 lower and none higher",
  someField:
    'a field on some items (D-115): a manager creates it, sets it on one item; as the employee, that item shows it and a second does not; required with "some" is refused (INVALID_INPUT) on create and update, nothing written',
  employeeSwitches:
    'what employees can do (D-135): a manager saves "Set low-stock levels" off, then "Add items" off; the employee is refused each (STOCK_LEVELS_MANAGERS_ONLY, PERMISSION_DENIED) and cannot save the switches; the manager is never limited; on again, the employee adds items',
  unitCost:
    'unit cost (D-136): a manager\'s is stored and read back through the rules; the audit says only "added"; with "See item costs" at its default the employee cannot read it, and their own cost is refused (PERMISSION_DENIED) on create and edit; nothing changes',
  reorderTarget:
    '"Reorder up to" (D-136): refused (INVALID_INPUT) on create and on edit; nothing is written',
  seeItemCosts:
    '"See item costs" (D-136 A3): the manager turns it on through updateCompanySettings; the employee then reads the cost through the rules (1250); turned off again, the read is refused',

  integrity:
    'integrityCheck, forced once: reports the drift seeded in this company, nothing else here, and no company failed',
} as const;

interface User {
  email: string;
  uid?: string;
  idToken?: string;
}

/** Where the run is, for an exception's detail (`exception:<step>:<kind>`). */
let step = 'main';
/** Deletes the leftovers it lists (runbook §13.5); without it, the run only lists them. */
const SWEEP_FLAG = '--sweep-leftovers';

async function main(): Promise<void> {
  const cfg = guard(
    'cloud-check-items',
    process.argv.slice(2),
    process.env,
    process.stdin.isTTY && process.stdout.isTTY,
    [SWEEP_FLAG],
  );
  const password = await askPassword('Password for the three throwaway accounts');

  initializeApp({ projectId: PROJECT, credential: applicationDefault() });
  const auth = getAuth();
  const db = getFirestore();

  // Leftovers of earlier runs that couldn't clean up: listed first (dry run); deleted only with
  // --sweep-leftovers. Only this check's own, by its naming and age (check-sweep-rules.ts).
  const sweepLines = await sweepOrList(db, auth, Date.now(), cfg.flags.has(SWEEP_FLAG), (error) =>
    exceptionDetail('leftovers', error),
  );
  for (const line of sweepLines) say(line);

  const runId = randomUUID().slice(0, 8);
  const users: Record<'manager' | 'employee' | 'outsider', User> = {
    manager: { email: `cloud-check-${runId}-manager@example.com` },
    employee: { email: `cloud-check-${runId}-employee@example.com` },
    outsider: { email: `cloud-check-${runId}-outsider@example.com` },
  };
  /** `stray`: a company the employee made anyway (an older server, D-106), for the cleanup. */
  const companies: { a?: CompanyId; b?: CompanyId; stray?: CompanyId } = {};
  /** Item IDs by name, as created. */
  const ids: Record<string, string> = {};
  let categoryId = '';
  let appCheck = '';
  const outcomes: boolean[] = [];

  const report = (name: string, ok: boolean, detail: string) => {
    outcomes.push(ok);
    say(ok ? `PASS ${name}` : failLine(name, detail));
  };
  const check = async (name: string, run: () => Promise<true | string>): Promise<boolean> => {
    let result: true | string;
    step = stepOf(Object.keys(CHECKS).find((key) => CHECKS[key as keyof typeof CHECKS] === name));
    try {
      result = await run();
    } catch (error) {
      result = exceptionDetail(step, error);
    }
    report(name, result === true, typeof result === 'string' ? result : '');
    return result === true;
  };
  const notRun = fixedDetail('not-run');

  const call = (name: string, user: User, data: unknown) =>
    postJson(
      `${FUNCTIONS}/${name}`,
      { data },
      { Authorization: `Bearer ${user.idToken ?? ''}`, 'X-Firebase-AppCheck': appCheck },
    );
  /** A Firestore REST request as a client: the rules and App Check decide. */
  const rest = async (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    token: string,
    body?: unknown,
  ): Promise<Response> => {
    const res = await fetch(`${FIRESTORE}/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Firebase-AppCheck': appCheck,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Response['body'] };
  };
  /** `companies/<id>`, from the job-only repo helper (tenant paths are built only there). */
  const companyPath = (id: CompanyId | undefined) =>
    id === undefined ? '' : jobCompanyDoc(id).path;
  /** One page of a History filter plan (D-100), as the app reads it, under the real indexes. */
  const runHistory = async (token: string, plan: SourcePlan) => {
    const res = await fetch(`${FIRESTORE}/${companyPath(companies.a)}:runQuery`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Firebase-AppCheck': appCheck,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(historyQueryBody(plan)),
    });
    return readQueryResponse(res.status, await res.json().catch(() => ({})));
  };
  const runQuery = async (token: string, spec: Parameters<typeof runQueryBody>[0]) => {
    const res = await fetch(`${FIRESTORE}/${companyPath(companies.a)}:runQuery`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Firebase-AppCheck': appCheck,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(runQueryBody(spec)),
    });
    return readQueryResponse(res.status, await res.json().catch(() => ({})));
  };
  const item = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    categoryId: null,
    supplierId: null,
    locationId: null,
    unit: { label: 'each' },
    precision: 0,
    quantity: 0,
    minQuantity: null,
    custom: {},
    ...extra,
  });
  const createItem = (user: User, name: string, extra: Record<string, unknown> = {}) =>
    call('createItem', user, {
      companyId: companies.a,
      requestId: randomUUID(),
      item: item(name, extra),
    });
  /** Creates an item and remembers its ID; anything but a new item is the failure detail. */
  const created = async (user: User, name: string, extra: Record<string, unknown> = {}) => {
    const res = await createItem(user, name, extra);
    if (res.status !== 200) return responseDetail(res);
    const id = res.body.result?.['id'];
    if (typeof id !== 'string' || !/^[A-Za-z0-9]{20}$/.test(id)) return fixedDetail('no-item-id');
    ids[name] = id;
    return true;
  };
  const companyA = () => jobCompanyDoc(companies.a as CompanyId);
  const itemCount = async () =>
    (await companyA().collection('meta').doc('usage').get()).get('itemCount') as unknown;
  const countWhere = async (status: 'active' | 'archived') =>
    (
      await jobCompanyCollection(companies.a as CompanyId, 'items')
        .where('status', '==', status)
        .count()
        .get()
    ).data().count;
  /** A Google API call with the owner's Application Default Credentials. */
  const google = async (url: string, body: unknown) => {
    const { access_token: token } = await applicationDefault().getAccessToken();
    return postJson(url, body, { Authorization: `Bearer ${token}` });
  };
  const movementCount = async () =>
    (
      await jobCompanyCollection(companies.a as CompanyId, 'stockMovements')
        .count()
        .get()
    ).data().count;

  try {
    const setupOk = await check(CHECKS.setup, async () => {
      step = 'token-exchange';
      const exchanged = await postJson(
        `https://firebaseappcheck.googleapis.com/v1/projects/${cfg.projectNumber}/apps/${cfg.appId}:exchangeDebugToken?key=${cfg.apiKey}`,
        { debugToken: cfg.debugToken },
      );
      if (exchanged.status !== 200 || typeof exchanged.body['token'] !== 'string') {
        return countDetail('httpStatus', exchanged.status);
      }
      appCheck = exchanged.body['token'];
      for (const [role, user] of Object.entries(users)) {
        step = 'create-accounts';
        const made = await auth.createUser({
          email: user.email,
          password,
          emailVerified: true,
          displayName: `Cloud Check ${role}`,
        });
        user.uid = made.uid;
        step = 'sign-in';
        const signedIn = await postJson(
          `${IDENTITY}/accounts:signInWithPassword?key=${cfg.apiKey}`,
          { email: user.email, password, returnSecureToken: true },
        );
        if (signedIn.status !== 200 || typeof signedIn.body['idToken'] !== 'string') {
          return countDetail('httpStatus', signedIn.status);
        }
        user.idToken = signedIn.body['idToken'];
      }
      for (const [key, user] of [
        ['a', users.manager],
        ['b', users.outsider],
      ] as const) {
        step = 'create-company';
        const res = await call('createCompany', user, {
          name: `Cloud check ${runId} ${key}`,
          timezone: 'America/Toronto',
          requestId: randomUUID(),
        });
        if (res.status !== 200) return responseDetail(res);
        const id = res.body.result?.['companyId'];
        if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) {
          return fixedDetail('no-company-id');
        }
        companies[key] = id;
      }
      step = 'invite';
      const invited = await call('inviteMember', users.manager, {
        companyId: companies.a,
        email: users.employee.email,
        role: 'employee',
      });
      if (invited.status !== 200) return responseDetail(invited);
      step = 'accept-invite';
      const joined = await call('acceptInvite', users.employee, {
        companyId: companies.a,
        inviteId: invited.body.result?.['inviteId'],
        token: invited.body.result?.['token'],
      });
      if (joined.status !== 200) return responseDetail(joined);
      if (joined.body.result?.['role'] !== 'employee') return fixedDetail('wrong-role');
      step = 'create-category';
      const category = await call('createReferenceEntry', users.manager, {
        companyId: companies.a,
        requestId: randomUUID(),
        entry: { kind: 'category', name: 'Paint' },
      });
      if (category.status !== 200) return responseDetail(category);
      const id = category.body.result?.['id'];
      if (typeof id !== 'string') return fixedDetail('no-item-id');
      categoryId = id;
      return true;
    });
    if (!setupOk) {
      for (const [key, name] of Object.entries(CHECKS))
        if (key !== 'setup') report(name, false, notRun);
      return;
    }

    // Created in this order, so "updated" (newest first) is the reverse.
    const createdOk = await check(CHECKS.create, async () => {
      for (const [name, extra] of [
        ['Alpha primer', { sku: 'AP-1', quantity: 8, minQuantity: 2, categoryId }],
        ['Beta brush', { sku: 'PRM-7', quantity: 1, minQuantity: 5 }],
        ['Primer gray', { sku: 'GR-2', quantity: 3, categoryId }],
      ] as const) {
        const result = await created(users.manager, name, extra);
        if (result !== true) return result;
      }
      // Employees set levels while "Set low-stock levels" is on, its default (D-131, D-135);
      // a manager turning it off is the employeeSwitches line.
      const result = await created(users.employee, 'Cleaning swabs', {
        quantity: 5,
        minQuantity: 1,
      });
      if (result !== true) return result;
      const docs = (await jobCompanyCollection(companies.a as CompanyId, 'items').get()).docs;
      if (docs.length !== 4) return countDetail('items', docs.length);
      const byName = new Map(docs.map((d) => [d.get('name') as string, d]));
      const swabs = byName.get('Cleaning swabs');
      const ok =
        swabs !== undefined &&
        swabs.get('createdBy') === users.employee.uid &&
        swabs.get('minQuantity') === 1 &&
        byName.get('Alpha primer')?.get('createdBy') === users.manager.uid &&
        byName.get('Alpha primer')?.get('lowStock') === false &&
        byName.get('Beta brush')?.get('lowStock') === true;
      return ok || fixedDetail('wrong-item');
    });

    const skuOk = await check(CHECKS.sku, async () => {
      if (!createdOk) return notRun;
      const first = await created(users.manager, 'Delta tape', { sku: 'DT-9' });
      if (first !== true) return first;
      const live = await createItem(users.manager, 'Echo tape', { sku: 'dt-9' });
      if (live.body.error?.message !== 'SKU_TAKEN') return responseDetail(live);
      const archived = await call('archiveItem', users.manager, {
        companyId: companies.a,
        id: ids['Delta tape'],
      });
      if (archived.status !== 200) return responseDetail(archived);
      const reserved = await createItem(users.employee, 'Echo tape', { sku: 'DT-9' });
      return reserved.body.error?.message === 'SKU_TAKEN_ARCHIVED' || responseDetail(reserved);
    });

    await check(CHECKS.lists, async () => {
      if (!skuOk) return notRun;
      const token = users.employee.idToken ?? '';
      const cases: Array<[Record<string, unknown>, string[]]> = [
        [{ sort: 'name' }, ['Alpha primer', 'Beta brush', 'Cleaning swabs', 'Primer gray']],
        [{ sort: 'quantity' }, ['Beta brush', 'Primer gray', 'Cleaning swabs', 'Alpha primer']],
        [{ sort: 'updated' }, ['Cleaning swabs', 'Primer gray', 'Beta brush', 'Alpha primer']],
        [{ facet: { field: 'categoryId', id: categoryId } }, ['Alpha primer', 'Primer gray']],
        [{ lowStockOnly: true }, ['Beta brush']],
        [{ status: 'archived' }, ['Delta tape']],
      ];
      for (const [request, expected] of cases) {
        const [spec] = itemQuerySpecs(itemListRequestSchema.parse(request));
        if (spec === undefined) return fixedDetail('wrong-results');
        const outcome = await runQuery(token, spec);
        if (outcome.kind === 'refused') return countDetail('httpStatus', outcome.status);
        if (outcome.kind !== 'ok') return fixedDetail(outcome.kind);
        const names = outcome.docs.map((d) => d.name);
        if (JSON.stringify(names) !== JSON.stringify(expected)) return fixedDetail('wrong-results');
      }
      // "pr": the name branch finds "Alpha primer" (a later word, D-214) and "Primer gray",
      // the SKU branch "Beta brush" (PRM-7).
      const branches = itemQuerySpecs(itemListRequestSchema.parse({ search: 'pr' }));
      const found: Array<Array<{ id: string; name: string }>> = [];
      for (const spec of branches) {
        const outcome = await runQuery(token, spec);
        if (outcome.kind === 'refused') return countDetail('httpStatus', outcome.status);
        if (outcome.kind !== 'ok') return fixedDetail(outcome.kind);
        found.push(outcome.docs);
      }
      const [byName = [], bySku = []] = found;
      const merged = mergeSearchPage(byName, bySku, new Set()).items.map((d) => d.name);
      return (
        (branches.map((s) => s.branch).join() === 'name,sku' &&
          byName.length === 2 &&
          bySku.length === 1 &&
          JSON.stringify(merged) ===
            JSON.stringify(['Alpha primer', 'Primer gray', 'Beta brush'])) ||
        fixedDetail('wrong-results')
      );
    });

    await check(CHECKS.shapes, async () => {
      const token = users.manager.idToken ?? '';
      for (const shape of allItemListShapes()) {
        for (const spec of itemQuerySpecs(shape)) {
          const outcome = await runQuery(token, spec);
          if (outcome.kind === 'refused') return countDetail('httpStatus', outcome.status);
          if (outcome.kind !== 'ok') return fixedDetail(outcome.kind);
        }
      }
      // D-116, D-117: the dashboard's queries. The three counts, the two to-confirm sums, the
      // low-stock list and recent activity as the employee and the manager (every member runs
      // them); the open-requests list as the manager.
      const read = async (user: User, path: string, body: Record<string, unknown>) => {
        const res = await fetch(`${FIRESTORE}/${companyPath(companies.a)}${path}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${user.idToken ?? ''}`,
            'X-Firebase-AppCheck': appCheck,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        });
        return { status: res.status, body: await res.json().catch((): unknown => ({})) };
      };
      for (const user of [users.employee, users.manager]) {
        const aggregations = [
          ...ITEM_COUNT_KINDS.map((kind) => ({
            body: itemCountBody(itemCountWhere(kind)),
            alias: 'count' as const,
          })),
          ...['everyone', user.uid ?? ''].map((key) => ({
            body: audienceSumBody(key),
            alias: 'remaining' as const,
          })),
        ];
        for (const { body, alias } of aggregations) {
          const res = await read(user, ':runAggregationQuery', body);
          const outcome = readSumResponse(res.status, res.body, alias);
          if (outcome.kind === 'refused') return countDetail('httpStatus', outcome.status);
          if (outcome.kind !== 'sum') return fixedDetail(outcome.kind);
        }
        for (const body of [runQueryBody(lowStockListSpec()), recentMovementsBody()]) {
          const res = await read(user, ':runQuery', body);
          const listed = readQueryResponse(res.status, res.body);
          if (listed.kind === 'refused') return countDetail('httpStatus', listed.status);
          if (listed.kind !== 'ok') return fixedDetail(listed.kind);
        }
      }
      const open = await read(users.manager, ':runQuery', openRequestsBody());
      const listed = readQueryResponse(open.status, open.body);
      if (listed.kind === 'refused') return countDetail('httpStatus', listed.status);
      return listed.kind === 'ok' || fixedDetail(listed.kind);
    });

    await check(CHECKS.movement, async () => {
      if (!createdOk) return notRun;
      const id = ids['Alpha primer'] ?? '';
      const path = `${companyPath(companies.a)}/stockMovements/init_${id}`;
      const ref = jobCompanyCollection(companies.a as CompanyId, 'stockMovements').doc(
        `init_${id}`,
      );
      const before = await ref.get();
      if (!before.exists || before.get('newQuantity') !== 8) return fixedDetail('no-movement');
      for (const user of [users.employee, users.manager]) {
        const read = await rest('GET', path, user.idToken ?? '');
        if (read.status !== 200) return countDetail('httpStatus', read.status);
        const fields = read.body['fields'] as Record<string, unknown> | undefined;
        const source = (
          fields?.['source'] as { mapValue?: { fields?: Record<string, unknown> } } | undefined
        )?.mapValue?.fields;
        if (stringField(fields, 'itemId') !== id || stringField(source, 'type') !== 'initial') {
          return fixedDetail('no-movement');
        }
      }
      const forgedId = `cloudcheck${runId}`;
      for (const user of [users.employee, users.manager]) {
        const token = user.idToken ?? '';
        for (const res of [
          await rest('PATCH', `${path}?updateMask.fieldPaths=newQuantity`, token, {
            fields: { newQuantity: { integerValue: '99' } },
          }),
          await rest('DELETE', path, token),
          await rest(
            'POST',
            `${companyPath(companies.a)}/stockMovements?documentId=${forgedId}`,
            token,
            { fields: { delta: { integerValue: '1' } } },
          ),
        ]) {
          if (res.status >= 200 && res.status < 300) return fixedDetail('writes-allowed');
          if (res.status !== 403) return countDetail('httpStatus', res.status);
        }
      }
      const after = await ref.get();
      const unchanged =
        after.exists &&
        after.updateTime?.isEqual(before.updateTime ?? Timestamp.now()) === true &&
        !(
          await jobCompanyCollection(companies.a as CompanyId, 'stockMovements')
            .doc(forgedId)
            .get()
        ).exists;
      if (!unchanged) return fixedDetail('movement-changed');
      const movements = await movementCount();
      return movements === 5 || countDetail('movements', movements);
    });

    await check(CHECKS.race, async () => {
      if (!createdOk) return notRun;
      const subRef = companyA().collection('billing').doc('subscription');
      for (let round = 1; round <= RACE_ROUNDS; round += 1) {
        const current = await itemCount();
        if (typeof current !== 'number') return fixedDetail('unexpected-result');
        const sub = (await subRef.get()).data() ?? {};
        await subRef.update({
          limitOverrides: { maxItems: current + 1 },
          updatedAt: Timestamp.now(),
          version: (sub['version'] as number) + 1,
        });
        const results = await Promise.all([
          createItem(users.manager, `Race ${String(round)} manager`),
          createItem(users.employee, `Race ${String(round)} employee`),
        ]);
        const wins = results.filter((r) => r.status === 200).length;
        if (wins !== 1) return countDetail('wins', wins);
        const loser = results.find((r) => r.status !== 200);
        if (loser?.body.error?.message !== 'PLAN_LIMIT_EXCEEDED') return responseDetail(loser);
        const after = await itemCount();
        if (after !== current + 1) return countDetail('itemCount', Number(after));
      }
      return true;
    });

    await check(CHECKS.count, async () => {
      const count = await itemCount();
      const active = await countWhere('active');
      if (count !== active) return countDetail('itemCount', Number(count));
      const archived = await countWhere('archived');
      if (archived !== 1) return countDetail('items', archived);
      const movements = await movementCount();
      return movements === active + archived || countDetail('movements', movements);
    });

    /** Every read must be refused; `allowed` is the status a refusal may have. */
    const refusedReads = async (token: string, allowed: number[]) => {
      const id = ids['Alpha primer'] ?? '';
      const [spec] = itemQuerySpecs(itemListRequestSchema.parse({}));
      const reads = [
        await rest('GET', `${companyPath(companies.a)}/items/${id}`, token),
        await rest('GET', `${companyPath(companies.a)}/stockMovements/init_${id}`, token),
      ];
      for (const res of reads) {
        if (res.status === 200) return fixedDetail('reads-allowed');
        if (!allowed.includes(res.status)) return countDetail('httpStatus', res.status);
      }
      if (spec === undefined) return fixedDetail('unexpected-result');
      const listed = await runQuery(token, spec);
      if (listed.kind === 'ok') return fixedDetail('reads-allowed');
      if (listed.kind !== 'refused') return fixedDetail(listed.kind);
      return allowed.includes(listed.status) || countDetail('httpStatus', listed.status);
    };

    await check(CHECKS.outsider, async () => {
      if (!createdOk) return notRun;
      const token = users.outsider.idToken ?? '';
      // Control: the token works for the outsider's own company.
      const own = await rest('GET', companyPath(companies.b), token);
      if (own.status !== 200) return countDetail('httpStatus', own.status);
      return refusedReads(token, [403]);
    });

    await check(CHECKS.forged, async () => {
      if (!createdOk) return notRun;
      const { resigned, unsigned } = forgedTokens(
        users.outsider.idToken ?? '',
        users.manager.uid ?? '',
      );
      for (const token of [resigned, unsigned]) {
        const result = await refusedReads(token, [401, 403]);
        if (result !== true) return result;
        const entitlement = await call(
          'getEntitlement',
          { email: '', idToken: token },
          { companyId: companies.a },
        );
        if (entitlement.status === 200) return fixedDetail('reads-allowed');
        if (entitlement.status !== 401) return responseDetail(entitlement);
      }
      return true;
    });

    await check(CHECKS.members, async () => {
      const members = `${companyPath(companies.a)}/members`;
      const employee = users.employee.idToken ?? '';
      const verdict = memberListVerdict({
        employeeOwn: (await rest('GET', `${members}/${users.employee.uid ?? ''}`, employee)).status,
        employeeOther: (await rest('GET', `${members}/${users.manager.uid ?? ''}`, employee))
          .status,
        employeeList: (await rest('GET', members, employee)).status,
        managerList: (await rest('GET', members, users.manager.idToken ?? '')).status,
      });
      if (verdict === true) return true;
      if ('label' in verdict) return fixedDetail(verdict.label);
      return countDetail('httpStatus', verdict.httpStatus);
    });

    /**
     * The item-limit rounds (line 7) leave company A at its limit through a test override; lift
     * it before creating more items. Idempotent: the order-link and stock lines both call it.
     */
    const liftItemLimit = async () => {
      const subRef = companyA().collection('billing').doc('subscription');
      const sub = (await subRef.get()).data() ?? {};
      const overrides = sub['limitOverrides'] as Record<string, unknown> | undefined;
      if (overrides === undefined || Object.keys(overrides).length === 0) return;
      await subRef.update({
        limitOverrides: {},
        updatedAt: Timestamp.now(),
        version: (sub['version'] as number) + 1,
      });
    };

    // D-097, after the list checks (their expected results don't include these items).
    const LINK = 'https://www.example.com/ink';
    const linkOf = async (id: string) =>
      (
        await jobCompanyCollection(companies.a as CompanyId, 'items')
          .doc(id)
          .get()
      ).get('orderLink') as unknown;
    const linkedOk = await check(CHECKS.orderLinkCreate, async () => {
      await liftItemLimit();
      const result = await created(users.employee, 'Link ink', {
        orderLink: ' HTTPS://www.Example.com/ink ',
      });
      if (result !== true) return result;
      const id = ids['Link ink'] ?? '';
      const audit = (
        await jobCompanyCollection(companies.a as CompanyId, 'auditLog')
          .where('targetId', '==', id)
          .get()
      ).docs.map((d) => d.get('metadata') as Record<string, unknown>);
      const verdict = createdLinkVerdict(await linkOf(id), LINK, audit[0]);
      if (verdict !== true) return fixedDetail(verdict);
      return audit.length === 1 || countDetail('items', audit.length);
    });

    /** A call that must be refused with `code`, leaving the link as it was. */
    const refusedLink = async (id: string, code: string, send: () => ReturnType<typeof call>) => {
      const before = await linkOf(id);
      const res = await send();
      const verdict = refusedVerdict(
        { status: res.status, code: res.body.error?.message },
        code,
        before,
        await linkOf(id),
      );
      if (verdict === 'response') return responseDetail(res);
      if (verdict !== true) return fixedDetail(verdict);
      return true;
    };

    await check(CHECKS.orderLinkUnsafe, async () => {
      if (!linkedOk) return notRun;
      const id = ids['Link ink'] ?? '';
      const before = await itemCount();
      const onCreate = await createItem(users.manager, 'Unsafe link', {
        orderLink: 'javascript:alert(1)',
      });
      if (onCreate.status === 200) return fixedDetail('writes-allowed');
      if (onCreate.body.error?.message !== 'INVALID_INPUT') return responseDetail(onCreate);
      if ((await itemCount()) !== before) return fixedDetail('writes-allowed');
      return refusedLink(id, 'INVALID_INPUT', () =>
        call('updateItem', users.manager, {
          companyId: companies.a,
          id,
          expectedVersion: 1,
          changes: { orderLink: 'javascript:alert(1)' },
        }),
      );
    });

    await check(CHECKS.orderLinkEmployee, async () => {
      if (!linkedOk) return notRun;
      const id = ids['Link ink'] ?? '';
      for (const orderLink of ['https://evil.example/', null]) {
        const result = await refusedLink(id, 'PERMISSION_DENIED', () =>
          call('updateItem', users.employee, {
            companyId: companies.a,
            id,
            expectedVersion: 1,
            changes: { orderLink },
          }),
        );
        if (result !== true) return result;
      }
      return true;
    });

    // D-083: the manager and the employee each use 1, six times, at the same time (each user's
    // calls in sequence: one user's parallel calls would race the rate limiter, D-066).
    await check(CHECKS.stock, async () => {
      if (!createdOk) return notRun;
      await liftItemLimit();
      const made = await created(users.manager, 'Stock race', {
        quantity: STOCK_START,
        minQuantity: STOCK_MIN,
      });
      if (made !== true) return made;
      const itemId = ids['Stock race'] ?? '';
      const note = `cloud check note ${runId}`;
      const useOne = async (user: User) => {
        for (let i = 0; i < STOCK_USES; i += 1) {
          const res = await call('adjustStock', user, {
            companyId: companies.a,
            itemId,
            requestId: randomUUID(),
            mode: 'delta',
            delta: -1,
            // D-086: one change carries a note, which must stay on its movement.
            ...(user === users.manager && i === 0 ? { note } : {}),
          });
          if (res.status !== 200) return responseDetail(res);
        }
        return true;
      };
      const results = await Promise.all([useOne(users.manager), useOne(users.employee)]);
      const refused = results.find((r) => r !== true);
      if (refused !== undefined) return refused;

      const end = STOCK_START - 2 * STOCK_USES;
      const quantity: unknown = (await companyA().collection('items').doc(itemId).get()).get(
        'quantity',
      );
      if (quantity !== end) return countDetail('quantity', Number(quantity));
      const manual = (
        await jobCompanyCollection(companies.a as CompanyId, 'stockMovements')
          .where('itemId', '==', itemId)
          .get()
      ).docs
        .map((d) => d.data())
        .filter((m) => (m['source'] as { type?: string } | undefined)?.type === 'manual');
      if (manual.length !== 2 * STOCK_USES) return countDetail('movements', manual.length);
      const byStart = new Map(manual.map((m) => [m['previousQuantity'], m['newQuantity']]));
      let at: unknown = STOCK_START;
      for (let i = 0; i < manual.length && byStart.has(at); i += 1) at = byStart.get(at);
      if (byStart.size !== manual.length || at !== end) return fixedDetail('chain-broken');

      const events = (
        await jobCompanyCollection(companies.a as CompanyId, 'events')
          .where('type', '==', 'item.low_stock')
          .get()
      ).docs.filter((d) => (d.get('payload') as { itemId?: string }).itemId === itemId);
      if (events.length !== 1) return countDetail('events', events.length);
      const movementId = (events[0]?.get('payload') as { movementId?: string }).movementId ?? '';
      const crossing = (
        await jobCompanyCollection(companies.a as CompanyId, 'stockMovements')
          .doc(movementId)
          .get()
      ).data();
      if (
        crossing?.['previousQuantity'] !== STOCK_MIN + 1 ||
        crossing['newQuantity'] !== STOCK_MIN
      ) {
        return fixedDetail('wrong-event');
      }
      // The note is on exactly one movement, and in no event or audit entry (D-086).
      if (manual.filter((m) => m['note'] === note).length !== 1) return fixedDetail('note-missing');
      const elsewhere = JSON.stringify([
        (await jobCompanyCollection(companies.a as CompanyId, 'events').get()).docs.map((d) =>
          d.data(),
        ),
        (await jobCompanyCollection(companies.a as CompanyId, 'auditLog').get()).docs.map((d) =>
          d.data(),
        ),
      ]);
      return !elsewhere.includes(note) || fixedDetail('note-leaked');
    });

    // D-091: the employee's "used 5" should have been "used 3"; the correction adds 2, once.
    await check(CHECKS.correct, async () => {
      if (!createdOk) return notRun;
      const made = await created(users.manager, 'Correction target', { quantity: 10 });
      if (made !== true) return made;
      const itemId = ids['Correction target'] ?? '';
      const used = await call('adjustStock', users.employee, {
        companyId: companies.a,
        itemId,
        requestId: randomUUID(),
        mode: 'delta',
        delta: -5,
      });
      if (used.status !== 200) return responseDetail(used);
      const movementId = used.body.result?.['movementId'];
      if (typeof movementId !== 'string') return fixedDetail('no-movement');
      const note = `cloud check correction ${runId}`;
      const correct = (user: User, requestId: string, intendedDelta: number) =>
        call('correctMovement', user, {
          companyId: companies.a,
          movementId,
          requestId,
          intendedDelta,
          note,
        });

      const byEmployee = await correct(users.employee, randomUUID(), -3);
      if (byEmployee.status === 200) return fixedDetail('writes-allowed');
      if (byEmployee.body.error?.message !== 'PERMISSION_DENIED') return responseDetail(byEmployee);

      const requestId = randomUUID();
      const first = await correct(users.manager, requestId, -3);
      if (first.status !== 200) return responseDetail(first);
      const firstResult = first.body.result;
      if (firstResult?.['applied'] !== true || firstResult['quantity'] !== 7) {
        return fixedDetail('wrong-correction');
      }
      const retry = await correct(users.manager, requestId, -3);
      if (retry.status !== 200) return responseDetail(retry);
      if (
        retry.body.result?.['applied'] !== false ||
        retry.body.result['movementId'] !== firstResult['movementId']
      ) {
        return fixedDetail('not-noop');
      }
      const second = await correct(users.manager, randomUUID(), -4);
      if (second.status === 200) return fixedDetail('writes-allowed');
      if (second.body.error?.message !== 'ALREADY_CORRECTED') return responseDetail(second);

      const quantity: unknown = (await companyA().collection('items').doc(itemId).get()).get(
        'quantity',
      );
      if (quantity !== 7) return countDetail('quantity', Number(quantity));
      const movements = (
        await jobCompanyCollection(companies.a as CompanyId, 'stockMovements')
          .where('itemId', '==', itemId)
          .get()
      ).docs;
      if (movements.length !== 3) return countDetail('movements', movements.length);
      const correction = movements.find((d) => d.id === `corr_${movementId}`)?.data();
      return (
        (correction?.['delta'] === 2 &&
          correction['correctsMovementId'] === movementId &&
          correction['performedBy'] === users.manager.uid &&
          correction['note'] === note) ||
        fixedDetail('wrong-correction')
      );
    });

    // D-100: every History filter shape, as the manager and as the employee.
    await check(CHECKS.history, async () => {
      if (!createdOk) return notRun;
      const itemId = ids['Alpha primer'] ?? '';
      const runs: HistoryRun[] = [];
      for (const chip of chipsFor(true)) {
        for (const mine of [null, users.employee.uid ?? '']) {
          for (const range of [
            null,
            { from: Date.now() - 30 * 86_400_000, to: Date.now() + 86_400_000 },
          ]) {
            const filter = { chip, mine, range };
            for (const plan of historyPlan(itemId, true, filter)) {
              runs.push({
                asEmployee: false,
                source: plan.source,
                outcome: await runHistory(users.manager.idToken ?? '', plan),
              });
              // The employee runs the same shape: allowed on movements, refused on the audit log.
              runs.push({
                asEmployee: true,
                source: plan.source,
                outcome: await runHistory(users.employee.idToken ?? '', plan),
              });
            }
          }
        }
      }
      const verdict = historyVerdict(runs);
      if (verdict === true) return true;
      if ('label' in verdict) return fixedDetail(verdict.label);
      return countDetail('httpStatus', verdict.httpStatus);
    });

    // D-101: the Usage card's aggregation, as the employee, on two items whose changes the check
    // made: the stock race (12 uses of 1) and the corrected change ("used 5" → "used 3").
    await check(CHECKS.usage, async () => {
      if (!createdOk) return notRun;
      const sumsFor = async (itemId: string) => {
        const res = await fetch(`${FIRESTORE}/${companyPath(companies.a)}:runAggregationQuery`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${users.employee.idToken ?? ''}`,
            'X-Firebase-AppCheck': appCheck,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(usageAggregationBody(itemId, 0, Date.now() + 86_400_000)),
        });
        return readAggregationResponse(res.status, await res.json().catch(() => ({})));
      };
      const verdict = usageVerdict([
        { outcome: await sumsFor(ids['Stock race'] ?? ''), used: 2 * STOCK_USES, received: 0 },
        { outcome: await sumsFor(ids['Correction target'] ?? ''), used: 3, received: 0 },
      ]);
      if (verdict === true) return true;
      if ('label' in verdict) return fixedDetail(verdict.label);
      if ('count' in verdict) return countDetail(verdict.count, Math.round(verdict.value));
      return countDetail('httpStatus', verdict.httpStatus);
    });

    // D-102: after every line that needs the employee, so an older server that lets them leave
    // fails only this line.
    await check(CHECKS.leave, async () => {
      if (users.employee.uid === undefined) return notRun;
      const res = await call('leaveCompany', users.employee, { companyId: companies.a });
      const after = await companyA()
        .collection('members')
        .doc(users.employee.uid ?? '')
        .get();
      const verdict = employeeLeaveVerdict(
        { status: res.status, code: res.body.error?.message },
        after.get('status') as unknown,
      );
      if (verdict === 'response') return responseDetail(res);
      if (verdict !== true) return fixedDetail(verdict);
      return true;
    });

    // D-106: the employee belongs only to company A, as an employee (the leave line above kept
    // them there). Their own company would be made at a derived ID: it must not exist.
    await check(CHECKS.employeeCreate, async () => {
      if (users.employee.uid === undefined) return notRun;
      const requestId = randomUUID();
      const res = await call('createCompany', users.employee, {
        name: `Cloud check ${runId}`,
        timezone: 'America/Toronto',
        requestId,
      });
      const id = deriveCompanyId(users.employee.uid, requestId);
      const exists = (await jobCompanyDoc(id).get()).exists;
      if (exists) companies.stray = id;
      const verdict = employeeCreateVerdict(
        { status: res.status, code: res.body.error?.message },
        exists,
      );
      if (verdict === 'response') return responseDetail(res);
      if (verdict !== true) return fixedDetail(verdict);
      return true;
    });

    // D-093, D-109: seeded here (the callables would take minutes for 201 items) at quantity 0 and
    // with no movement: nothing but movement-repo creates movements (D-008), and 0 is the sum of
    // none, so the integrity run below finds them consistent. A category holds exactly 200 of
    // them; the location holds those and one more.
    await check(CHECKS.confirmFlow, async () => {
      if (!createdOk || users.employee.uid === undefined) return notRun;
      const company = companies.a as CompanyId;
      const manager = users.manager.uid ?? '';
      const seededAt = Timestamp.now();
      const place = `cfmPlace${runId}`.padEnd(20, 'Q').slice(0, 20);
      const label = `Confirm ${runId}`;
      const audited = {
        status: 'active',
        createdAt: seededAt,
        createdBy: manager,
        updatedAt: seededAt,
        version: 1,
      };
      const itemIds = Array.from({ length: 201 }, (_, i) =>
        `cfm${String(i).padStart(3, '0')}${runId}`.padEnd(20, 'Q').slice(0, 20),
      );
      const writer = db.bulkWriter();
      void writer.set(
        jobCompanyCollection(company, 'categories').doc(place),
        categoryDocSchema.parse({ name: label, nameLower: nameKey(label), ...audited }),
      );
      void writer.set(
        jobCompanyCollection(company, 'locations').doc(place),
        locationDocSchema.parse({ name: label, nameLower: nameKey(label), ...audited }),
      );
      for (const [i, id] of itemIds.entries()) {
        const name = `Confirm item ${String(i)}`;
        void writer.set(
          jobCompanyCollection(company, 'items').doc(id),
          itemDocSchema.parse({
            name,
            nameLower: nameKey(name),
            categoryId: i < 200 ? place : null,
            supplierId: null,
            locationId: place,
            custom: {},
            unit: 'each',
            precision: 0,
            quantity: 0,
            minQuantity: null,
            lowStock: false,
            status: 'active',
            procurement: { state: 'none' },
            createdAt: seededAt,
            createdBy: manager,
            createdByName: 'Cloud check',
            updatedAt: seededAt,
            updatedBy: manager,
            version: 1,
          }),
        );
      }
      await writer.close();

      const requests = () => companyA().collection('confirmRequests');
      const countOf = async (query: FirebaseFirestore.Query) =>
        (await query.count().get()).data().count;
      const flagged = () =>
        countOf(companyA().collection('items').where('pendingConfirm', '==', true));
      const send = (scope: Record<string, unknown>) =>
        call('sendConfirmRequest', users.manager, {
          companyId: companies.a,
          requestId: randomUUID(),
          scope,
          audience: { kind: 'everyone' },
          message: `Cloud check ${runId}: please confirm quantity.`,
        });

      // 201 in the location: refused, nothing written.
      const requestsBefore = await countOf(requests());
      const refused = await send({ kind: 'location', id: place });
      const tooMany = {
        status: refused.status,
        code: refused.body.error?.message,
        wroteAnything: (await countOf(requests())) !== requestsBefore || (await flagged()) !== 0,
      };

      // Exactly 200 in the category: one request, and no item's updatedAt or version touched.
      const accepted = await send({ kind: 'category', id: place });
      const result = (accepted.body.result ?? {}) as {
        confirmRequestId?: string | null;
        itemCount?: number;
      };
      const rid = result.confirmRequestId ?? '';
      const categoryItems = await db.getAll(
        ...itemIds.slice(0, 200).map((id) => jobCompanyCollection(company, 'items').doc(id)),
      );
      const sent = {
        status: accepted.status,
        code: accepted.body.error?.message,
        itemCount: result.itemCount ?? 0,
        requestItems:
          rid === '' ? 0 : await countOf(requests().doc(rid).collection('requestItems')),
        flagged: await flagged(),
        touched: categoryItems.filter(
          (d) => d.get('version') !== 1 || !(d.get('updatedAt') as Timestamp).isEqual(seededAt),
        ).length,
      };

      // The employee confirms one: the answer, in the same transaction as the stock change.
      const answeredId = itemIds[0] ?? '';
      const answer = await call('adjustStock', users.employee, {
        companyId: companies.a,
        itemId: answeredId,
        requestId: randomUUID(),
        mode: 'set',
        quantity: 0,
        expectedQuantity: 0,
      });
      const movementId = (answer.body.result as { movementId?: string } | undefined)?.movementId;
      const movement =
        movementId === undefined
          ? undefined
          : (await jobCompanyCollection(company, 'stockMovements').doc(movementId).get()).data();
      const requestItem =
        rid === ''
          ? undefined
          : (await requests().doc(rid).collection('requestItems').doc(answeredId).get()).data();
      const answeredItem = (
        await jobCompanyCollection(company, 'items').doc(answeredId).get()
      ).data();
      const answered = {
        status: answer.status,
        code: answer.body.error?.message,
        confirmOnMovement:
          rid !== '' &&
          (movement?.['confirm'] as { requestId?: string } | undefined)?.requestId === rid,
        requestItemAnswered: requestItem?.['status'] === 'answered',
        itemCleared: answeredItem !== undefined && !('pendingConfirm' in answeredItem),
        remaining: rid === '' ? -1 : ((await requests().doc(rid).get()).get('remaining') as number),
      };

      // The manager cancels the other 199.
      const cancelledRes = await call('cancelConfirmRequest', users.manager, {
        companyId: companies.a,
        requestId: randomUUID(),
        confirmRequestId: rid === '' ? 'missingAAAAAAAAAAAA1' : rid,
      });
      const cancelled = {
        status: cancelledRes.status,
        code: cancelledRes.body.error?.message,
        requestStatus:
          rid === '' ? undefined : ((await requests().doc(rid).get()).get('status') as string),
        stillFlagged: await flagged(),
      };

      const verdict = confirmFlowVerdict({ tooMany, sent, answered, cancelled });
      if (verdict === true) return true;
      if ('label' in verdict) return fixedDetail(verdict.label);
      if ('count' in verdict) return countDetail(verdict.count, verdict.value);
      const responses = {
        tooMany: refused,
        sent: accepted,
        answered: answer,
        cancelled: cancelledRes,
      };
      return responseDetail(responses[verdict.response]);
    });

    // D-111: one request to the manager alone and one to everyone, each about one item seeded as
    // line 21 seeds them (quantity 0, no movement). A removed account is the member document a
    // removal leaves (status 'removed'), seeded for the outsider: no new account is needed.
    await check(CHECKS.confirmAudience, async () => {
      if (!createdOk || users.employee.uid === undefined || users.outsider.uid === undefined) {
        return notRun;
      }
      const company = companies.a as CompanyId;
      const manager = users.manager.uid ?? '';
      const employeeToken = users.employee.idToken ?? '';
      const seededAt = Timestamp.now();
      const [forManager, forEveryone] = ['M', 'E'].map((tag) =>
        `aud${tag}${runId}`.padEnd(20, 'Q').slice(0, 20),
      ) as [string, string];
      const writer = db.bulkWriter();
      for (const id of [forManager, forEveryone]) {
        const name = `Audience item ${id.slice(3, 4)}`;
        void writer.set(
          jobCompanyCollection(company, 'items').doc(id),
          itemDocSchema.parse({
            name,
            nameLower: nameKey(name),
            categoryId: null,
            supplierId: null,
            locationId: null,
            custom: {},
            unit: 'each',
            precision: 0,
            quantity: 0,
            minQuantity: null,
            lowStock: false,
            status: 'active',
            procurement: { state: 'none' },
            createdAt: seededAt,
            createdBy: manager,
            createdByName: 'Cloud check',
            updatedAt: seededAt,
            updatedBy: manager,
            version: 1,
          }),
        );
      }
      const removedUid = users.outsider.uid;
      void writer.set(
        jobCompanyCollection(company, 'members').doc(removedUid),
        memberDocSchema.parse({
          uid: removedUid,
          email: users.outsider.email,
          displayName: 'Cloud check removed',
          role: 'employee',
          status: 'removed',
          joinedAt: seededAt,
          invitedBy: manager,
          removedAt: seededAt,
          removedBy: manager,
        }),
      );
      await writer.close();

      const requests = () => companyA().collection('confirmRequests');
      const send = (itemId: string, audience: Record<string, unknown>) =>
        call('sendConfirmRequest', users.manager, {
          companyId: companies.a,
          requestId: randomUUID(),
          scope: { kind: 'items', itemIds: [itemId] },
          audience,
          message: `Cloud check ${runId}: please confirm quantity.`,
        });
      const idOf = (res: Response) =>
        (res.body.result as { confirmRequestId?: string | null } | undefined)?.confirmRequestId ??
        '';

      const managerRes = await send(forManager, { kind: 'people', uids: [manager] });
      const everyoneRes = await send(forEveryone, { kind: 'everyone' });
      const managerRid = idOf(managerRes);
      const everyoneRid = idOf(everyoneRes);
      const stored = managerRid !== '' && (await requests().doc(managerRid).get()).data();
      const storedOk =
        stored !== false &&
        stored !== undefined &&
        JSON.stringify(stored['audience']) ===
          JSON.stringify({ kind: 'people', uids: [manager] }) &&
        JSON.stringify(stored['audienceKeys']) === JSON.stringify([manager]) &&
        stored['confirmRequestId'] === managerRid;

      const requestsBefore = (await requests().count().get()).data().count;
      const removedRes = await send(forManager, { kind: 'people', uids: [removedUid] });
      const wroteAnything = (await requests().count().get()).data().count !== requestsBefore;

      const asEmployee = (path: string, body?: Record<string, unknown>) =>
        fetch(`${FIRESTORE}/${companyPath(companies.a)}${path}`, {
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            Authorization: `Bearer ${employeeToken}`,
            'X-Firebase-AppCheck': appCheck,
            'Content-Type': 'application/json',
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      const list = async (body: Record<string, unknown>): Promise<AudienceRead> => {
        const res = await asEmployee(':runQuery', body);
        const outcome = readQueryResponse(res.status, await res.json().catch(() => ({})));
        return outcome.kind === 'ok' ? { kind: 'ok', ids: outcome.docs.map((d) => d.id) } : outcome;
      };
      const sum = async (key: string): Promise<AudienceRead> => {
        const res = await asEmployee(':runAggregationQuery', audienceSumBody(key));
        return readSumResponse(res.status, await res.json().catch(() => ({})));
      };
      const employeeUid = users.employee.uid;
      const flow = {
        toManager: {
          status: managerRes.status,
          code: managerRes.body.error?.message,
          id: managerRid,
        },
        toEveryone: {
          status: everyoneRes.status,
          code: everyoneRes.body.error?.message,
          id: everyoneRid,
        },
        stored: storedOk,
        removed: { status: removedRes.status, code: removedRes.body.error?.message, wroteAnything },
        employeeGet:
          managerRid === '' ? 0 : (await asEmployee(`/confirmRequests/${managerRid}`)).status,
        listEveryone: await list(audienceListBody('everyone')),
        listMine: await list(audienceListBody(employeeUid)),
        sumEveryone: await sum('everyone'),
        sumMine: await sum(employeeUid),
        itemPage: await list(
          audienceByIdBody('everyone', managerRid === '' ? 'missingAAAAAAAAAAAA1' : managerRid),
        ),
      };

      // Leave nothing open for later runs: cancel both (the cleanup deletes the company anyway).
      for (const rid of [managerRid, everyoneRid]) {
        if (rid !== '') {
          await call('cancelConfirmRequest', users.manager, {
            companyId: companies.a,
            requestId: randomUUID(),
            confirmRequestId: rid,
          });
        }
      }

      const verdict = audienceFlowVerdict(flow);
      if (verdict === true) return true;
      if ('label' in verdict) return fixedDetail(verdict.label);
      if ('count' in verdict) return countDetail(verdict.count, verdict.value);
      if ('httpStatus' in verdict) return countDetail('httpStatus', verdict.httpStatus);
      const responses = { toManager: managerRes, toEveryone: everyoneRes, removed: removedRes };
      return responseDetail(responses[verdict.response]);
    });

    // D-109: an answer's difference stays inside Used or Received, and is also its counted part.
    // The item is seeded at 0 with no movement, as line 21's; every change after goes through
    // the callables, so the integrity run below finds it consistent (10 - 3 = 7).
    await check(CHECKS.countedUsage, async () => {
      if (!createdOk || users.employee.uid === undefined) return notRun;
      const company = companies.a as CompanyId;
      const manager = users.manager.uid ?? '';
      const seededAt = Timestamp.now();
      const itemId = `cntUse${runId}`.padEnd(20, 'Q').slice(0, 20);
      await jobCompanyCollection(company, 'items')
        .doc(itemId)
        .set(
          itemDocSchema.parse({
            name: `Counted usage ${runId}`,
            nameLower: nameKey(`Counted usage ${runId}`),
            categoryId: null,
            supplierId: null,
            locationId: null,
            custom: {},
            unit: 'each',
            precision: 0,
            quantity: 0,
            minQuantity: null,
            lowStock: false,
            status: 'active',
            procurement: { state: 'none' },
            createdAt: seededAt,
            createdBy: manager,
            createdByName: 'Cloud check',
            updatedAt: seededAt,
            updatedBy: manager,
            version: 1,
          }),
        );
      const received = await call('adjustStock', users.employee, {
        companyId: companies.a,
        itemId,
        requestId: randomUUID(),
        mode: 'delta',
        delta: 10,
      });
      const sent = await call('sendConfirmRequest', users.manager, {
        companyId: companies.a,
        requestId: randomUUID(),
        scope: { kind: 'items', itemIds: [itemId] },
        audience: { kind: 'people', uids: [users.employee.uid] },
        message: `Cloud check ${runId}: please count it.`,
      });
      const rid =
        (sent.body.result as { confirmRequestId?: string | null } | undefined)?.confirmRequestId ??
        '';
      const counted = await call('adjustStock', users.employee, {
        companyId: companies.a,
        itemId,
        requestId: randomUUID(),
        mode: 'set',
        quantity: 7,
        expectedQuantity: 10,
      });
      const movementId = (counted.body.result as { movementId?: string } | undefined)?.movementId;
      const movement =
        movementId === undefined
          ? undefined
          : (await jobCompanyCollection(company, 'stockMovements').doc(movementId).get()).data();
      const res = await fetch(`${FIRESTORE}/${companyPath(companies.a)}:runAggregationQuery`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${users.employee.idToken ?? ''}`,
          'X-Firebase-AppCheck': appCheck,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(usageAggregationBody(itemId, 0, Date.now() + 86_400_000)),
      });
      const verdict = countedUsageVerdict({
        responses: [received, sent, counted],
        answered:
          rid !== '' &&
          (movement?.['confirm'] as { requestId?: string } | undefined)?.requestId === rid,
        outcome: readAggregationResponse(res.status, await res.json().catch(() => ({}))),
        expected: { used: 3, received: 10, countedLower: 3, countedHigher: 0 },
      });
      if (verdict === true) return true;
      if ('label' in verdict) return fixedDetail(verdict.label);
      if ('count' in verdict) return countDetail(verdict.count, verdict.value);
      if ('httpStatus' in verdict) return countDetail('httpStatus', verdict.httpStatus);
      return responseDetail([received, sent, counted][verdict.response]);
    });

    // D-115: a field only some items have. Both items go through the callables, so the integrity
    // run below finds them consistent; the cleanup deletes the field with the company.
    await check(CHECKS.someField, async () => {
      if (!createdOk) return notRun;
      await liftItemLimit();
      const company = companies.a as CompanyId;
      const fields = jobCompanyCollection(company, 'customFields');
      const value = '12 V';
      const made = await call('createCustomField', users.manager, {
        companyId: companies.a,
        requestId: randomUUID(),
        field: { label: `Voltage ${runId}`, type: 'text', required: false, appliesTo: 'some' },
      });
      const fieldId = (made.body.result as { id?: string } | undefined)?.id;
      const withValue = await createItem(users.manager, `Lamp ${runId}`, {
        custom: fieldId === undefined ? {} : { [fieldId]: value },
      });
      const without = await createItem(users.manager, `Cable ${runId}`);
      const calls = [made, withValue, without];
      /** The employee's read of an item: its status and its custom map's string values. */
      const read = async (res: Awaited<ReturnType<typeof call>>) => {
        const id = (res.body.result as { id?: string } | undefined)?.id ?? 'missing';
        const got = await rest(
          'GET',
          `${companyPath(companies.a)}/items/${id}`,
          users.employee.idToken ?? '',
        );
        const map = (
          got.body['fields'] as
            | { custom?: { mapValue?: { fields?: Record<string, { stringValue?: unknown }> } } }
            | undefined
        )?.custom?.mapValue?.fields;
        const custom =
          map === undefined
            ? undefined
            : Object.fromEntries(Object.entries(map).map(([k, v]) => [k, v.stringValue]));
        return { status: got.status, custom };
      };
      const reads = [await read(withValue), await read(without)];
      const fieldsBefore = (await fields.count().get()).data().count;
      const onCreate = await call('createCustomField', users.manager, {
        companyId: companies.a,
        requestId: randomUUID(),
        field: { label: `Wattage ${runId}`, type: 'text', required: true, appliesTo: 'some' },
      });
      const onUpdate = await call('updateCustomField', users.manager, {
        companyId: companies.a,
        id: fieldId ?? 'missing',
        expectedVersion: 1,
        changes: { required: true },
      });
      const stored = fieldId === undefined ? undefined : (await fields.doc(fieldId).get()).data();
      const refusals = [onCreate, onUpdate];
      const verdict = someFieldVerdict({
        calls: calls.map((r) => ({ status: r.status, code: r.body.error?.message })),
        fieldId,
        value,
        reads,
        refusals: refusals.map((r) => ({ status: r.status, code: r.body.error?.message })),
        fieldsBefore,
        fieldsAfter: (await fields.count().get()).data().count,
        storedAfter: stored,
      });
      if (verdict === true) return true;
      if ('label' in verdict) return fixedDetail(verdict.label);
      if ('httpStatus' in verdict) return countDetail('httpStatus', verdict.httpStatus);
      return responseDetail([...calls, ...refusals][verdict.response]);
    });

    // D-135 slice 2: the real writer end to end. Everything goes through the callables; the
    // switches end as they started (all on but editing), and the cleanup deletes the company.
    await check(CHECKS.employeeSwitches, async () => {
      if (!createdOk) return notRun;
      await liftItemLimit();
      const company = jobCompanyDoc(companies.a as CompanyId);
      // All six (D-136 A3): the writer stores the sixth too.
      const defaults = {
        addItems: true,
        editItems: false,
        setStockLevels: true,
        addCustomFields: true,
        receiveDeliveries: true,
        seeItemCosts: false,
      };
      const save = async (user: User, employees: typeof defaults) =>
        call('updateCompanySettings', user, {
          companyId: companies.a,
          expectedVersion: (await company.get()).get('version') as number,
          changes: { employees },
        });

      const levelsOff = await save(users.manager, { ...defaults, setStockLevels: false });
      if (levelsOff.status !== 200) return responseDetail(levelsOff);
      const levels = await createItem(users.employee, `Switch levels ${runId}`, { minQuantity: 1 });
      if (levels.body.error?.message !== 'STOCK_LEVELS_MANAGERS_ONLY') {
        return levels.status === 200 ? fixedDetail('writes-allowed') : responseDetail(levels);
      }

      const addOff = await save(users.manager, {
        ...defaults,
        addItems: false,
        setStockLevels: false,
      });
      if (addOff.status !== 200) return responseDetail(addOff);
      const stored: unknown = (await company.get()).get('settings.employees');
      if (
        JSON.stringify(stored) !==
        JSON.stringify({ ...defaults, addItems: false, setStockLevels: false })
      ) {
        return fixedDetail('unexpected-result');
      }
      const add = await createItem(users.employee, `Switch add ${runId}`);
      if (add.body.error?.message !== 'PERMISSION_DENIED') {
        return add.status === 200 ? fixedDetail('writes-allowed') : responseDetail(add);
      }
      const byManager = await createItem(users.manager, `Switch manager ${runId}`, {
        minQuantity: 1,
      });
      if (byManager.status !== 200) return fixedDetail('writes-refused');
      const byEmployee = await save(users.employee, defaults);
      if (byEmployee.body.error?.message !== 'PERMISSION_DENIED') {
        return byEmployee.status === 200
          ? fixedDetail('writes-allowed')
          : responseDetail(byEmployee);
      }

      const back = await save(users.manager, defaults);
      if (back.status !== 200) return responseDetail(back);
      const again = await createItem(users.employee, `Switch back ${runId}`, { minQuantity: 1 });
      if (again.status !== 200) return fixedDetail('writes-refused');

      // The last settings entry names only the switches that changed.
      const entries = (
        await jobCompanyCollection(companies.a as CompanyId, 'auditLog')
          .where('action', '==', 'company.settings_updated')
          .get()
      ).docs.map((d) => d.get('metadata') as Record<string, unknown>);
      const turnedBack = entries.some(
        (m) =>
          m['changedFields'] === 'employees' &&
          m['employees_addItems'] === 'on' &&
          m['employees_setStockLevels'] === 'on' &&
          Object.keys(m).length === 3,
      );
      return turnedBack || fixedDetail('wrong-audit');
    });

    // D-136: after the switches line put them back to the five defaults, so "See item costs" is
    // missing here: off, as in every company until a manager turns it on.
    await check(CHECKS.unitCost, async () => {
      if (!createdOk) return notRun;
      await liftItemLimit();
      const res = await createItem(users.manager, `Costed ${runId}`, { unitCost: 1250 });
      if (res.status !== 200) return responseDetail(res);
      const id = res.body.result?.['id'];
      if (typeof id !== 'string' || !/^[A-Za-z0-9]{20}$/.test(id)) return fixedDetail('no-item-id');
      ids[`Costed ${runId}`] = id;
      const path = `${companyPath(companies.a)}/itemCosts/${id}`;
      const readBack = async () => {
        const asManager = await rest('GET', path, users.manager.idToken ?? '');
        if (asManager.status !== 200) return null;
        const fields = asManager.body['fields'] as
          { unitCostMinor?: { integerValue?: string } } | undefined;
        return fields?.unitCostMinor?.integerValue ?? 'missing';
      };
      // A refusal here is the rules not deployed (or older than D-136): the item saved anyway.
      const stored = await readBack();
      if (stored === null) return fixedDetail('cost-read-refused');
      if (stored !== '1250') return fixedDetail('wrong-cost');
      const audits = (
        await jobCompanyCollection(companies.a as CompanyId, 'auditLog')
          .where('action', '==', 'item.cost_changed')
          .get()
      ).docs.filter((d) => d.get('targetId') === id);
      if (audits.length !== 1) return countDetail('auditEntries', audits.length);
      const metadata = audits[0]?.get('metadata') as Record<string, unknown> | undefined;
      if (JSON.stringify(metadata) !== JSON.stringify({ name: `Costed ${runId}`, cost: 'added' })) {
        return fixedDetail('cost-in-audit');
      }

      const asEmployee = await rest('GET', path, users.employee.idToken ?? '');
      if (asEmployee.status === 200) return fixedDetail('reads-allowed');
      if (asEmployee.status !== 403) return countDetail('httpStatus', asEmployee.status);
      const ownCreate = await createItem(users.employee, `Employee cost ${runId}`, {
        unitCost: 1,
      });
      const ownEdit = await call('updateItem', users.employee, {
        companyId: companies.a,
        id,
        expectedVersion: 1,
        changes: { unitCost: 1 },
      });
      for (const own of [ownCreate, ownEdit]) {
        if (own.body.error?.message !== 'PERMISSION_DENIED') {
          return own.status === 200 ? fixedDetail('writes-allowed') : responseDetail(own);
        }
      }
      return (await readBack()) === '1250' || fixedDetail('wrong-cost');
    });

    await check(CHECKS.reorderTarget, async () => {
      if (!createdOk) return notRun;
      const create = await createItem(users.manager, `Reorder ${runId}`, { reorderTarget: 10 });
      const edit = await call('updateItem', users.manager, {
        companyId: companies.a,
        id: ids['Alpha primer'],
        expectedVersion: 1,
        changes: { reorderTarget: 10 },
      });
      for (const res of [create, edit]) {
        if (res.body.error?.message !== 'INVALID_INPUT') {
          return res.status === 200 ? fixedDetail('writes-allowed') : responseDetail(res);
        }
      }
      return true;
    });

    // D-136 A3: after the unit-cost line, whose item it reads. The switch goes back off at the end,
    // as every company starts.
    await check(CHECKS.seeItemCosts, async () => {
      const id = ids[`Costed ${runId}`];
      if (!createdOk || id === undefined) return notRun;
      const company = jobCompanyDoc(companies.a as CompanyId);
      const path = `${companyPath(companies.a)}/itemCosts/${id}`;
      const switches = (seeItemCosts: boolean) => ({
        addItems: true,
        editItems: false,
        setStockLevels: true,
        addCustomFields: true,
        receiveDeliveries: true,
        seeItemCosts,
      });
      const save = async (seeItemCosts: boolean) =>
        call('updateCompanySettings', users.manager, {
          companyId: companies.a,
          expectedVersion: (await company.get()).get('version') as number,
          changes: { employees: switches(seeItemCosts) },
        });

      const on = await save(true);
      if (on.status !== 200) return responseDetail(on);
      if ((await company.get()).get('settings.employees.seeItemCosts') !== true) {
        return fixedDetail('unexpected-result');
      }
      const asEmployee = await rest('GET', path, users.employee.idToken ?? '');
      if (asEmployee.status !== 200) return fixedDetail('cost-read-refused');
      const fields = asEmployee.body['fields'] as
        { unitCostMinor?: { integerValue?: string } } | undefined;
      if (fields?.unitCostMinor?.integerValue !== '1250') return fixedDetail('wrong-cost');

      const off = await save(false);
      if (off.status !== 200) return responseDetail(off);
      const again = await rest('GET', path, users.employee.idToken ?? '');
      if (again.status === 200) return fixedDetail('reads-allowed');
      if (again.status !== 403) return countDetail('httpStatus', again.status);
      return true;
    });

    // D-092: drift one item of this company on purpose, force the job once, and read its lines.
    // The job only reads; every other item here was changed through the callables and must match.
    await check(CHECKS.integrity, async () => {
      if (!createdOk) return notRun;
      const made = await created(users.manager, 'Drift probe', { quantity: 4 });
      if (made !== true) return made;
      const driftId = ids['Drift probe'] ?? '';
      const { writeTime } = await companyA()
        .collection('items')
        .doc(driftId)
        .update({ quantity: 5 });
      const sinceMs = writeTime.toMillis();

      // Forced once; a quota or transient error is retried with backoff, as in the trials check.
      let forced = false;
      for (let attempt = 0, wait = MIN_POLL_MS; attempt < 4 && !forced; attempt += 1, wait *= 2) {
        const res = await google(
          `https://cloudscheduler.googleapis.com/v1/${INTEGRITY_JOB}:run`,
          {},
        );
        if (res.status === 200) forced = true;
        else if (!isTransient(res.status)) return countDetail('httpStatus', res.status);
        else await sleep(wait);
      }
      if (!forced) return fixedDetail('scheduler-run');
      say('… waiting for integrityCheck (a minute or more)');

      const deadline = Date.now() + INTEGRITY_WAIT_MS;
      let verdict: IntegrityVerdict = { kind: 'wait' };
      let sawRun = false;
      let throttled: boolean;
      for (let wait = MIN_POLL_MS; ;) {
        await sleep(wait);
        const res = await google('https://logging.googleapis.com/v2/entries:list', {
          resourceNames: [`projects/${PROJECT}`],
          filter: `resource.type="cloud_run_revision" AND resource.labels.service_name="integritycheck" AND jsonPayload.job="integrityCheck" AND timestamp>="${new Date(sinceMs).toISOString()}"`,
          orderBy: 'timestamp asc',
          pageSize: 200,
        });
        throttled = isTransient(res.status);
        if (res.status === 200) {
          wait = MIN_POLL_MS;
          const logs = parseIntegrityLogs(res.body['entries']);
          sawRun = logs.runs.length > 0;
          verdict = integrityVerdict(logs, sinceMs, companies.a ?? '', driftId);
          if (verdict.kind !== 'wait') break;
        } else if (throttled) {
          wait = Math.min(wait * 2, MAX_POLL_MS);
        } else {
          return countDetail('httpStatus', res.status);
        }
        if (Date.now() + wait > deadline) break;
      }
      switch (verdict.kind) {
        case 'pass':
          return true;
        case 'failed':
          return countDetail('failed', verdict.failed);
        case 'false-mismatch':
          return fixedDetail('false-mismatch');
        default:
          if (throttled) return fixedDetail('logs-throttled');
          return sawRun ? fixedDetail('drift-not-reported') : fixedDetail('no-integrity-run-log');
      }
    });
  } finally {
    let cleaned = true;
    let cleanupFailure: string | undefined;
    // What couldn't be deleted is named, so it can be found (and swept by a later run).
    const left: Leftovers = { companies: [], accounts: [] };
    for (const id of [companies.a, companies.b, companies.stray]) {
      if (id === undefined) continue;
      try {
        await db.recursiveDelete(jobCompanyDoc(id));
      } catch (error) {
        cleaned = false;
        cleanupFailure ??= exceptionDetail('cleanup', error);
        left.companies.push({ id, name: '' });
      }
    }
    for (const user of Object.values(users)) {
      if (user.uid === undefined) continue;
      try {
        await db.recursiveDelete(db.collection('users').doc(user.uid));
        await auth.deleteUser(user.uid);
      } catch (error) {
        cleaned = false;
        cleanupFailure ??= exceptionDetail('cleanup', error);
        left.accounts.push({ uid: user.uid, email: user.email });
      }
    }
    report(
      'cleanup: both test companies and the three accounts deleted',
      cleaned,
      cleanupFailure ?? fixedDetail('unexpected-result'),
    );
    for (const line of leftBehindLines(left)) say(line);
    process.exitCode = outcomes.every(Boolean) ? 0 : 1;
  }
}

main().catch((error: unknown) => {
  // A refusal explains itself; anything else is reported without its message.
  say(error instanceof Refusal ? error.message : failLine('setup', exceptionDetail(step, error)));
  process.exitCode = 1;
});
