#!/usr/bin/env node
// Cloud check for Restock, slices 1 and 2 (Phase 6, D-125): CLOUD_DEV_RUNBOOK §43 and §44.
//
//   node scripts/operator/dist/cloud-check-restock.mjs --project pilotbin-dev
//
// Runs only against pilotbin-dev, with the owner's Application Default Credentials, real ID
// tokens and a real App Check token. It creates two throwaway accounts (a manager and an
// employee, who joins through a real invite), one company and three items; reports, follows up,
// decides not to order, orders, changes a date, receives, cancels an order and archives in that
// company only; and deletes everything it made, even
// when a check fails. To reach a follow-up without waiting a day, it moves its own report's
// `createdAt` two days back with the Admin SDK (the only direct write it makes).
//
// Input:
// - APP_CHECK_DEBUG_TOKEN: an App Check debug token registered for the web app (runbook §9).
// - NEXT_PUBLIC_FIREBASE_API_KEY, NEXT_PUBLIC_FIREBASE_APP_ID: the public web config, as in
//   apps/web/.env.cloud.local (source that file).
// - The password for the two throwaway accounts, typed at a hidden prompt (twice).
//
// Output: one `PASS <check>` or `FAIL <check> (<detail>)` line for the setup, each check and the
// cleanup, and nothing else. Details come only from scripts/lib/check-detail.mjs; no line names an
// ID, an email or a note. Exit 0 only when every line passed.
import { randomUUID } from 'node:crypto';

import { FUNCTIONS_REGION, type CompanyId } from '@pilotbin/shared';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldPath, getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';

import {
  countDetail,
  exceptionDetail,
  failLine,
  fixedDetail,
  responseDetail,
  stepOf,
} from '../../../scripts/lib/check-detail.mjs';
import { jobCompanyDoc } from '../core/repo';
import {
  askPassword,
  CHECK_PROJECT,
  guard,
  postJson,
  say,
  type Response,
} from './cloud-check-common';
import {
  readQueryResponse,
  readSumResponse,
  restockCountBody,
  restockTabBody,
} from './firestore-rest';
import { Refusal } from './guards';

const PROJECT = CHECK_PROJECT;
const FUNCTIONS = `https://${FUNCTIONS_REGION}-${PROJECT}.cloudfunctions.net`;
const IDENTITY = 'https://identitytoolkit.googleapis.com/v1';
const FIRESTORE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const DAY = 86_400_000;
/** Notes the check writes, so it can prove they reach nowhere but their request. */
const NOTE = 'Cloud check note: only on the request.';
const REASON = 'Cloud check reason: only on the request.';

/** The checks, in the order they run; each prints exactly one PASS or FAIL line. */
export const CHECKS = {
  setup: 'setup: App Check token, a manager and an employee (by invite), a company, three items',
  report:
    'report: the employee reports; pending, its first history entry, the item Reported, one audit entry and one event',
  duplicate: 'a second report is REQUEST_ALREADY_OPEN and names the first',
  tooSoon: 'a follow-up too soon is FOLLOW_UP_TOO_SOON with the time it becomes possible',
  followUp:
    "a non-reporter's follow-up is allowed and counts in the same limit (the reporter is then too soon)",
  untouched: "the item's updatedAt and version are unchanged by the report and the follow-up",
  reject: "Don't order needs a reason; with one, the report is rejected and the item cleared",
  archive: 'archiving an item cancels its pending report (item_archived) and clears the item',
  queries: 'the Reported, On order and Closed tabs and the three counts run for the employee',
  history: 'history entries are in write order; history, audit entries and events hold no note',
  // Slice 2.
  employeeOrder: "an employee's Mark as ordered is PERMISSION_DENIED",
  order:
    'a manager orders with a date: the item Ordered with overdueFrom; its updatedAt and version unchanged',
  arrival:
    "the arrival date changes: the request, a history entry and the item's overdueFrom follow",
  onOrder: 'archiving an item on order is ITEM_ON_ORDER and changes nothing',
  partial: 'a partial delivery: a delivery movement, the quantity, received so far',
  noCorrect: 'a delivery is DELIVERY_NOT_CORRECTABLE',
  complete: "the complete delivery: received, the item's procurement cleared",
  again: 'a second complete is REQUEST_NOT_ORDERED',
  overdue: 'an item nobody reported, ordered for earlier today: the overdue count finds it',
  cancelOrder: 'a manager cancels that order: cancelled, the item cleared, the overdue count 0',
} as const;

interface Account {
  email: string;
  name: string;
  uid?: string;
  idToken?: string;
}

/** Where the run is, for an exception's detail (`exception:<step>:<kind>`). */
let step = 'main';

async function main(): Promise<void> {
  const cfg = guard(
    'cloud-check-restock',
    process.argv.slice(2),
    process.env,
    process.stdin.isTTY && process.stdout.isTTY,
  );
  const password = await askPassword('Password for the two throwaway accounts');

  initializeApp({ projectId: PROJECT, credential: applicationDefault() });
  const auth = getAuth();
  const db: Firestore = getFirestore();
  const runId = randomUUID().slice(0, 8);
  const manager: Account = {
    email: `cloud-check-${runId}-restock-m@example.com`,
    name: 'Cloud Check Manager',
  };
  const employee: Account = {
    email: `cloud-check-${runId}-restock-e@example.com`,
    name: 'Cloud Check Employee',
  };
  let companyId: CompanyId | undefined;
  let appCheck = '';
  const items: string[] = [];
  /** The first report (followed up, then Don't order), and the one archiving cancels. */
  let first = '';
  let second = '';
  /** Slice 2: the paper's report, ordered and received; the toner's order, made unreported. */
  let third = '';
  let fourth = '';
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

  const call = (who: Account, name: string, data: unknown) =>
    postJson(
      `${FUNCTIONS}/${name}`,
      { data },
      { Authorization: `Bearer ${who.idToken ?? ''}`, 'X-Firebase-AppCheck': appCheck },
    );
  const companyRef = () => jobCompanyDoc(companyId as CompanyId);
  const itemDoc = async (index: number) =>
    (
      await companyRef()
        .collection('items')
        .doc(items[index] ?? '')
        .get()
    ).data() ?? {};
  const requestDoc = async (id: string) =>
    (await companyRef().collection('purchaseRequests').doc(id).get()).data() ?? {};
  const historyOf = async (id: string) =>
    (
      await companyRef()
        .collection('purchaseRequests')
        .doc(id)
        .collection('history')
        .orderBy(FieldPath.documentId())
        .get()
    ).docs;
  const auditActions = async () =>
    (await companyRef().collection('auditLog').get()).docs
      .map((d) => String(d.get('action')))
      .filter((action) => action.startsWith('purchase_request.'));
  const eventTypes = async () =>
    (await companyRef().collection('events').get()).docs
      .map((d) => String(d.get('type')))
      .filter((type) => type.startsWith('request.'));
  /** A query as the employee runs it, over the REST API (Security Rules and indexes apply). */
  const read = async (who: Account, verb: ':runQuery' | ':runAggregationQuery', body: unknown) => {
    const res = await fetch(`${FIRESTORE}/${companyRef().path}${verb}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${who.idToken ?? ''}`,
        'X-Firebase-AppCheck': appCheck,
      },
      body: JSON.stringify(body),
    });
    const json: unknown = await res.json().catch(() => ({}));
    return { status: res.status, body: json };
  };
  const reportLow = (who: Account, index: number, extra: Record<string, unknown> = {}) =>
    call(who, 'reportLowStock', {
      companyId,
      itemId: items[index],
      requestId: randomUUID(),
      ...extra,
    });
  const idOf = (res: Response) => {
    const id = res.body.result?.['purchaseRequestId'];
    return typeof id === 'string' ? id : '';
  };
  const signIn = async (who: Account): Promise<true | string> => {
    const created = await auth.createUser({
      email: who.email,
      password,
      emailVerified: true,
      displayName: who.name,
    });
    who.uid = created.uid;
    const signedIn = await postJson(`${IDENTITY}/accounts:signInWithPassword?key=${cfg.apiKey}`, {
      email: who.email,
      password,
      returnSecureToken: true,
    });
    if (signedIn.status !== 200 || typeof signedIn.body['idToken'] !== 'string') {
      return countDetail('httpStatus', signedIn.status);
    }
    who.idToken = signedIn.body['idToken'];
    return true;
  };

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
      step = 'create-accounts';
      for (const who of [manager, employee]) {
        const signed = await signIn(who);
        if (signed !== true) return signed;
      }
      step = 'create-company';
      const res = await call(manager, 'createCompany', {
        name: `Cloud check ${runId}`,
        timezone: 'America/Toronto',
        requestId: randomUUID(),
      });
      if (res.status !== 200) return responseDetail(res);
      const id = res.body.result?.['companyId'];
      if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) return fixedDetail('no-company-id');
      companyId = id;
      step = 'invite';
      const invited = await call(manager, 'inviteMember', {
        companyId,
        email: employee.email,
        role: 'employee',
      });
      if (invited.status !== 200) return responseDetail(invited);
      step = 'accept-invite';
      const accepted = await call(employee, 'acceptInvite', {
        companyId,
        inviteId: invited.body.result?.['inviteId'],
        token: invited.body.result?.['token'],
      });
      if (accepted.status !== 200) return responseDetail(accepted);
      step = 'create-item';
      for (const name of ['Cloud check ink', 'Cloud check paper', 'Cloud check toner']) {
        const made = await call(manager, 'createItem', {
          companyId,
          requestId: randomUUID(),
          item: {
            name,
            categoryId: null,
            supplierId: null,
            locationId: null,
            unit: { label: 'each' },
            precision: 0,
            quantity: 2,
            minQuantity: null,
            custom: {},
          },
        });
        const itemId = made.body.result?.['id'];
        if (made.status !== 200 || typeof itemId !== 'string') return responseDetail(made);
        items.push(itemId);
      }
      return true;
    });
    if (!setupOk) {
      for (const [key, name] of Object.entries(CHECKS))
        if (key !== 'setup') report(name, false, notRun);
      return;
    }

    const before = await itemDoc(0);
    const reported = await check(CHECKS.report, async () => {
      const res = await reportLow(employee, 0, { suggestedQuantity: 6, note: NOTE });
      if (res.status !== 200) return responseDetail(res);
      first = idOf(res);
      const request = await requestDoc(first);
      if (request['status'] !== 'pending' || request['requestedBy'] !== employee.uid) {
        return fixedDetail('not-reported');
      }
      const history = await historyOf(first);
      if (history.length !== 1 || history[0]?.id !== '0001_reported') {
        return countDetail('documents', history.length);
      }
      const procurement = (await itemDoc(0))['procurement'] as Record<string, unknown> | undefined;
      if (procurement?.['state'] !== 'reported' || procurement['requestId'] !== first) {
        return fixedDetail('wrong-pointer');
      }
      const audit = await auditActions();
      if (audit.length !== 1) return countDetail('auditEntries', audit.length);
      if (audit[0] !== 'purchase_request.reported') return fixedDetail('wrong-audit');
      const events = await eventTypes();
      if (events.length !== 1) return countDetail('events', events.length);
      return events[0] === 'request.created' || fixedDetail('wrong-event');
    });
    await check(CHECKS.duplicate, async () => {
      if (!reported) return notRun;
      const res = await reportLow(manager, 0);
      if (res.body.error?.message !== 'REQUEST_ALREADY_OPEN') return responseDetail(res);
      const named = (res.body.error as { details?: { purchaseRequestId?: unknown } }).details;
      if (named?.purchaseRequestId !== first) return fixedDetail('wrong-pointer');
      const all = await companyRef().collection('purchaseRequests').get();
      return all.size === 1 || countDetail('documents', all.size);
    });
    await check(CHECKS.tooSoon, async () => {
      if (!reported) return notRun;
      const res = await call(employee, 'sendFollowUp', {
        companyId,
        purchaseRequestId: first,
        requestId: randomUUID(),
      });
      if (res.body.error?.message !== 'FOLLOW_UP_TOO_SOON') return responseDetail(res);
      const created = (await requestDoc(first))['createdAt'] as Timestamp;
      const at = (res.body.error as { details?: { availableAtMs?: unknown } }).details;
      // The company's default: one day after the report.
      return at?.availableAtMs === created.toMillis() + DAY || fixedDetail('no-available-time');
    });
    const followed = await check(CHECKS.followUp, async () => {
      if (!reported) return notRun;
      step = 'follow-up';
      await companyRef()
        .collection('purchaseRequests')
        .doc(first)
        .update({ createdAt: Timestamp.fromMillis(Date.now() - 2 * DAY) });
      const res = await call(manager, 'sendFollowUp', {
        companyId,
        purchaseRequestId: first,
        requestId: randomUUID(),
      });
      if (res.status !== 200) return responseDetail(res);
      const request = await requestDoc(first);
      if (request['followUpCount'] !== 1) {
        return countDetail('followUps', Number(request['followUpCount']));
      }
      if (request['lastFollowUpBy'] !== manager.uid) return fixedDetail('not-counted');
      const reporter = await call(employee, 'sendFollowUp', {
        companyId,
        purchaseRequestId: first,
        requestId: randomUUID(),
      });
      if (reporter.body.error?.message !== 'FOLLOW_UP_TOO_SOON') return responseDetail(reporter);
      const last = request['lastFollowUpAt'] as Timestamp;
      const at = (reporter.body.error as { details?: { availableAtMs?: unknown } }).details;
      return at?.availableAtMs === last.toMillis() + DAY || fixedDetail('not-counted');
    });
    await check(CHECKS.untouched, async () => {
      if (!followed) return notRun;
      const after = await itemDoc(0);
      const same =
        (after['updatedAt'] as Timestamp).isEqual(before['updatedAt'] as Timestamp) &&
        after['version'] === before['version'];
      return same || fixedDetail('version-changed');
    });
    await check(CHECKS.reject, async () => {
      if (!reported) return notRun;
      const noReason = await call(manager, 'rejectPurchaseRequest', {
        companyId,
        purchaseRequestId: first,
        requestId: randomUUID(),
      });
      if (noReason.body.error?.message !== 'INVALID_INPUT') return responseDetail(noReason);
      const res = await call(manager, 'rejectPurchaseRequest', {
        companyId,
        purchaseRequestId: first,
        requestId: randomUUID(),
        note: REASON,
      });
      if (res.status !== 200) return responseDetail(res);
      const request = await requestDoc(first);
      if (request['status'] !== 'rejected' || request['decisionNote'] !== REASON) {
        return fixedDetail('not-rejected');
      }
      const state = ((await itemDoc(0))['procurement'] as Record<string, unknown> | undefined)?.[
        'state'
      ];
      return state === 'none' || fixedDetail('wrong-pointer');
    });
    await check(CHECKS.archive, async () => {
      const made = await reportLow(employee, 0);
      if (made.status !== 200) return responseDetail(made);
      second = idOf(made);
      const res = await call(manager, 'archiveItem', { companyId, id: items[0] });
      if (res.status !== 200) return responseDetail(res);
      const request = await requestDoc(second);
      if (request['status'] !== 'cancelled' || request['closeReason'] !== 'item_archived') {
        return fixedDetail('not-archived');
      }
      const item = await itemDoc(0);
      const cleared =
        item['status'] === 'archived' &&
        (item['procurement'] as Record<string, unknown> | undefined)?.['state'] === 'none';
      return cleared || fixedDetail('wrong-pointer');
    });
    await check(CHECKS.queries, async () => {
      const open = await reportLow(employee, 1);
      if (open.status !== 200) return responseDetail(open);
      third = idOf(open);
      const expected = { reported: 1, onOrder: 0, closed: second === '' ? 1 : 2 };
      for (const tab of ['reported', 'onOrder', 'closed'] as const) {
        const res = await read(employee, ':runQuery', restockTabBody(tab));
        const outcome = readQueryResponse(res.status, res.body);
        if (outcome.kind !== 'ok') {
          return outcome.kind === 'refused'
            ? countDetail('httpStatus', outcome.status)
            : fixedDetail(outcome.kind);
        }
        if (outcome.docs.length !== expected[tab]) {
          return countDetail('documents', outcome.docs.length);
        }
      }
      const nowIso = new Date().toISOString();
      const counts = { pending: 1, ordered: 0, overdue: 0 };
      for (const kind of ['pending', 'ordered', 'overdue'] as const) {
        const res = await read(employee, ':runAggregationQuery', restockCountBody(kind, nowIso));
        const outcome = readSumResponse(res.status, res.body, 'count');
        if (outcome.kind !== 'sum') {
          return outcome.kind === 'refused'
            ? countDetail('httpStatus', outcome.status)
            : fixedDetail(outcome.kind);
        }
        if (outcome.value !== counts[kind]) return countDetail('documents', outcome.value);
      }
      return true;
    });
    await check(CHECKS.history, async () => {
      if (!reported) return notRun;
      const ids = (await historyOf(first)).map((d) => d.id);
      const expected = ['0001_reported', '0002_follow_up', '0003_rejected'];
      if (JSON.stringify(ids) !== JSON.stringify(expected)) return fixedDetail('out-of-order');
      const everywhere = JSON.stringify([
        ...(await historyOf(first)).map((d) => d.data()),
        ...(await companyRef().collection('auditLog').get()).docs.map((d) => d.data()),
        ...(await companyRef().collection('events').get()).docs.map((d) => d.data()),
      ]);
      const leaked =
        everywhere.includes('Cloud check note') || everywhere.includes('Cloud check reason');
      return !leaked || fixedDetail('note-leaked');
    });

    // Slice 2 ------------------------------------------------------------------------------------
    const nowMs = () => Date.now();
    const zoneDay = (offsetDays: number) => {
      const key = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(nowMs());
      const [y, m, d] = key.split('-').map(Number) as [number, number, number];
      return new Date(Date.UTC(y, m - 1, d + offsetDays)).toISOString().slice(0, 10);
    };
    const markOrdered = (who: Account, target: unknown, extra: Record<string, unknown> = {}) =>
      call(who, 'markOrdered', {
        companyId,
        requestId: randomUUID(),
        target,
        expectedArrivalDate: zoneDay(7),
        ...extra,
      });
    const receiveIt = (rid: string, quantity: number, complete: boolean) =>
      call(employee, 'receiveItem', {
        companyId,
        purchaseRequestId: rid,
        requestId: randomUUID(),
        quantity,
        complete,
      });
    const countOf = async (kind: 'pending' | 'ordered' | 'overdue') => {
      const res = await read(
        employee,
        ':runAggregationQuery',
        restockCountBody(kind, new Date().toISOString()),
      );
      return readSumResponse(res.status, res.body, 'count');
    };
    const paperLines = () => ({ kind: 'requests', lines: [{ purchaseRequestId: third }] });
    let deliveryId = '';

    await check(CHECKS.employeeOrder, async () => {
      if (third === '') return notRun;
      const res = await markOrdered(employee, paperLines());
      if (res.body.error?.message !== 'PERMISSION_DENIED') return responseDetail(res);
      return (await requestDoc(third))['status'] === 'pending' || fixedDetail('not-noop');
    });
    const paperBefore = await itemDoc(1);
    const orderedOk = await check(CHECKS.order, async () => {
      if (third === '') return notRun;
      const res = await markOrdered(manager, paperLines());
      if (res.status !== 200) return responseDetail(res);
      const request = await requestDoc(third);
      if (request['status'] !== 'ordered' || request['expectedArrivalDate'] !== zoneDay(7)) {
        return fixedDetail('not-ordered');
      }
      const after = await itemDoc(1);
      const procurement = after['procurement'] as Record<string, unknown> | undefined;
      if (
        procurement?.['state'] !== 'ordered' ||
        !(procurement['overdueFrom'] instanceof Timestamp)
      ) {
        return fixedDetail('wrong-pointer');
      }
      const same =
        (after['updatedAt'] as Timestamp).isEqual(paperBefore['updatedAt'] as Timestamp) &&
        after['version'] === paperBefore['version'];
      return same || fixedDetail('version-changed');
    });
    await check(CHECKS.arrival, async () => {
      if (!orderedOk) return notRun;
      const res = await call(manager, 'updateExpectedArrival', {
        companyId,
        purchaseRequestId: third,
        requestId: randomUUID(),
        expectedArrivalDate: zoneDay(9),
        expectedArrivalTime: '10:30',
      });
      if (res.status !== 200) return responseDetail(res);
      const request = await requestDoc(third);
      const procurement = (await itemDoc(1))['procurement'] as Record<string, unknown>;
      const follows =
        request['expectedArrivalDate'] === zoneDay(9) &&
        request['arrivalChangeCount'] === 1 &&
        procurement['expectedArrivalDate'] === zoneDay(9) &&
        (procurement['overdueFrom'] as Timestamp).isEqual(request['overdueFrom'] as Timestamp);
      if (!follows) return fixedDetail('date-not-changed');
      const ids = (await historyOf(third)).map((d) => d.id);
      return ids.at(-1) === '0003_arrival_changed' || fixedDetail('out-of-order');
    });
    await check(CHECKS.onOrder, async () => {
      if (!orderedOk) return notRun;
      const res = await call(manager, 'archiveItem', { companyId, id: items[1] });
      if (res.body.error?.message !== 'ITEM_ON_ORDER') return responseDetail(res);
      return (await itemDoc(1))['status'] === 'active' || fixedDetail('not-noop');
    });
    const partialOk = await check(CHECKS.partial, async () => {
      if (!orderedOk) return notRun;
      const res = await receiveIt(third, 4, false);
      if (res.status !== 200) return responseDetail(res);
      const id = res.body.result?.['movementId'];
      if (typeof id !== 'string') return fixedDetail('no-movement');
      deliveryId = id;
      const movement = (await companyRef().collection('stockMovements').doc(id).get()).data();
      const source = movement?.['source'] as Record<string, unknown> | undefined;
      if (source?.['type'] !== 'delivery' || source['refId'] !== third) {
        return fixedDetail('no-movement');
      }
      const after = await itemDoc(1);
      if (after['quantity'] !== 6) return countDetail('quantity', Number(after['quantity']));
      const procurement = after['procurement'] as Record<string, unknown>;
      return procurement['receivedSoFar'] === 4 || fixedDetail('not-received');
    });
    await check(CHECKS.noCorrect, async () => {
      if (!partialOk) return notRun;
      const res = await call(manager, 'correctMovement', {
        companyId,
        movementId: deliveryId,
        requestId: randomUUID(),
        intendedDelta: 3,
        note: 'Cloud check',
      });
      return res.body.error?.message === 'DELIVERY_NOT_CORRECTABLE' || responseDetail(res);
    });
    const completeOk = await check(CHECKS.complete, async () => {
      if (!partialOk) return notRun;
      const res = await receiveIt(third, 2, true);
      if (res.status !== 200) return responseDetail(res);
      const request = await requestDoc(third);
      if (request['status'] !== 'received' || request['receivedQuantity'] !== 6) {
        return fixedDetail('not-received');
      }
      const state = ((await itemDoc(1))['procurement'] as Record<string, unknown>)['state'];
      return state === 'none' || fixedDetail('wrong-pointer');
    });
    await check(CHECKS.again, async () => {
      if (!completeOk) return notRun;
      const before: unknown = (await itemDoc(1))['quantity'];
      const res = await receiveIt(third, 1, true);
      if (res.body.error?.message !== 'REQUEST_NOT_ORDERED') return responseDetail(res);
      return (await itemDoc(1))['quantity'] === before || fixedDetail('not-noop');
    });
    const overdueOk = await check(CHECKS.overdue, async () => {
      const res = await markOrdered(
        manager,
        { kind: 'item', itemId: items[2] },
        { expectedArrivalDate: zoneDay(0), expectedArrivalTime: '00:00' },
      );
      if (res.status !== 200) return responseDetail(res);
      const ids = res.body.result?.['purchaseRequestIds'];
      fourth = Array.isArray(ids) && typeof ids[0] === 'string' ? ids[0] : '';
      const overdue = await countOf('overdue');
      if (overdue.kind !== 'sum') {
        return overdue.kind === 'refused'
          ? countDetail('httpStatus', overdue.status)
          : fixedDetail(overdue.kind);
      }
      return overdue.value === 1 || countDetail('documents', overdue.value);
    });
    await check(CHECKS.cancelOrder, async () => {
      if (!overdueOk || fourth === '') return notRun;
      const res = await call(manager, 'cancelPurchaseRequest', {
        companyId,
        purchaseRequestId: fourth,
        requestId: randomUUID(),
      });
      if (res.status !== 200) return responseDetail(res);
      if ((await requestDoc(fourth))['status'] !== 'cancelled') return fixedDetail('not-cancelled');
      const state = ((await itemDoc(2))['procurement'] as Record<string, unknown>)['state'];
      if (state !== 'none') return fixedDetail('wrong-pointer');
      const overdue = await countOf('overdue');
      return (overdue.kind === 'sum' && overdue.value === 0) || fixedDetail('wrong-results');
    });
  } finally {
    let cleaned = true;
    let cleanupFailure: string | undefined;
    try {
      if (companyId !== undefined) await db.recursiveDelete(companyRef());
    } catch (error) {
      cleaned = false;
      cleanupFailure ??= exceptionDetail('cleanup', error);
    }
    for (const who of [manager, employee]) {
      if (who.uid === undefined) continue;
      try {
        await db.recursiveDelete(db.collection('users').doc(who.uid));
        await auth.deleteUser(who.uid);
      } catch (error) {
        cleaned = false;
        cleanupFailure ??= exceptionDetail('cleanup', error);
      }
    }
    report(
      'cleanup: test company and both accounts deleted',
      cleaned,
      cleanupFailure ?? fixedDetail('unexpected-result'),
    );
    process.exitCode = outcomes.every(Boolean) ? 0 : 1;
  }
}

main().catch((error: unknown) => {
  // A refusal explains itself; anything else is reported without its message.
  say(error instanceof Refusal ? error.message : failLine('setup', exceptionDetail(step, error)));
  process.exitCode = 1;
});
