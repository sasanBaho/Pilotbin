import { mkdirSync, writeFileSync } from 'node:fs';

import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, setDoc } from 'firebase/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { asAdmin, COMPANY_A, COMPANY_B } from '../support/actors';
import {
  assertProjectIsDemo,
  emulators,
  PROJECT_ID,
  readRepoFile,
  REPO_ROOT,
} from '../support/emulators';
import { COVERAGE_DIR, fetchCoverage, type CoverageReport } from '../support/rules-coverage';

/**
 * Phase 1 task 9 / R-06: what the rules' membership lookups cost per request.
 *
 * Billing (Firestore pricing, 2026-10): rules are evaluated once per request (once per QUERY,
 * not per result), and each dependent document is billed once per request however often the
 * rules reference it; reads are billed even when the rules deny the request.
 *
 * Measured here on the test emulator, from the rules-coverage counters: the true/false count of
 * `exists(memberPath(cid))` rises by one each time a request looks the member document up. Every
 * document-access call in the rules targets that same document (asserted below), so the number of
 * lookups per request is the number of billed dependent reads per request.
 */
const RULES = readRepoFile('firebase/firestore.rules');
const SOURCE = RULES.split('\n');

interface Node {
  sourcePosition?: { line: number; column: number };
  values?: Array<{ value?: Record<string, unknown>; count: number }>;
  children?: Node[];
}

function flatten(nodes: Node[], out: Node[] = []): Node[] {
  for (const node of nodes) {
    if (node.sourcePosition !== undefined) out.push(node);
    flatten(node.children ?? [], out);
  }
  return out;
}

/** Evaluations (true or false) of every `exists(memberPath(cid))` call so far. */
function memberLookups(report: CoverageReport): number {
  return flatten(report.report as Node[])
    .filter((node) => {
      const { line, column } = node.sourcePosition ?? { line: 0, column: 0 };
      return SOURCE[line - 1]?.slice(column - 1).startsWith('exists(memberPath(') ?? false;
    })
    .flatMap((node) => node.values ?? [])
    .filter((value) => value.value !== undefined && 'boolValue' in value.value)
    .reduce((sum, value) => sum + value.count, 0);
}

/** The full argument of every get/exists/getAfter/existsAfter call, parentheses balanced. */
function documentAccessArguments(rules: string): string[] {
  const args: string[] = [];
  for (const match of rules.matchAll(/\b(?:get|exists|getAfter|existsAfter)\(/g)) {
    let depth = 1;
    let i = match.index + match[0].length;
    const start = i;
    while (i < rules.length && depth > 0) {
      if (rules[i] === '(') depth += 1;
      else if (rules[i] === ')') depth -= 1;
      i += 1;
    }
    args.push(rules.slice(start, i - 1).trim());
  }
  return args;
}

let env: RulesTestEnvironment;

/** Member lookups caused by one request (coverage before vs after). */
async function lookupsFor(request: () => Promise<unknown>): Promise<number> {
  const before = memberLookups((await fetchCoverage()).json);
  await request();
  return memberLookups((await fetchCoverage()).json) - before;
}

const as = (uid: string, verified = true) =>
  env
    .authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: verified })
    .firestore();

async function seed(members: number, auditEntries: number) {
  await env.clearFirestore();
  await asAdmin(env, async (db) => {
    for (const cid of [COMPANY_A, COMPANY_B]) {
      await setDoc(doc(db, `companies/${cid}`), { name: 'Acme Signs' });
    }
    await setDoc(doc(db, `companies/${COMPANY_A}/members/alice`), {
      status: 'active',
      role: 'manager',
    });
    await setDoc(doc(db, `companies/${COMPANY_A}/members/bob`), {
      status: 'active',
      role: 'employee',
    });
    await setDoc(doc(db, `companies/${COMPANY_B}/members/carol`), {
      status: 'active',
      role: 'manager',
    });
    for (let i = 0; i < members - 2; i += 1) {
      await setDoc(doc(db, `companies/${COMPANY_A}/members/extra${String(i)}`), {
        status: 'active',
        role: 'employee',
      });
    }
    await setDoc(doc(db, `companies/${COMPANY_A}/billing/subscription`), { status: 'trialing' });
    for (let i = 0; i < auditEntries; i += 1) {
      await setDoc(doc(db, `companies/${COMPANY_A}/auditLog/e${String(i)}`), { action: 'x.y' });
    }
    await setDoc(doc(db, 'users/alice'), { displayName: 'Alice' });
    await setDoc(doc(db, `users/alice/memberships/${COMPANY_A}`), { companyName: 'Acme' });
  });
}

interface Row {
  request: string;
  outcome: 'allowed' | 'denied';
  results: number;
  memberLookups: number;
}
const rows: Row[] = [];

async function measure(
  request: string,
  outcome: Row['outcome'],
  results: number,
  run: () => Promise<unknown>,
) {
  const lookups = await lookupsFor(() =>
    outcome === 'allowed' ? assertSucceeds(run()) : assertFails(run()),
  );
  rows.push({ request, outcome, results, memberLookups: lookups });
  return lookups;
}

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: RULES },
  });
});

afterAll(async () => {
  const dir = `${REPO_ROOT}${COVERAGE_DIR}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    `${dir}/get-cost.json`,
    `${JSON.stringify({ measuredOn: 'firestore emulator (test project)', generatedAt: new Date().toISOString(), rows }, null, 2)}\n`,
  );
  await env.cleanup();
});

describe('rules get() cost (R-06)', () => {
  it('every document-access call in the rules targets the caller’s own member document', () => {
    const targets = documentAccessArguments(RULES);
    expect(targets.length).toBeGreaterThan(0);
    for (const target of targets) expect(target).toBe('memberPath(cid)');
    expect(RULES).toContain('/companies/$(cid)/members/$(request.auth.uid)');
  });

  it('self paths (users/{uid}) never look a member document up', async () => {
    await seed(2, 1);
    expect(
      await measure('get users/{uid} (self)', 'allowed', 1, () =>
        getDoc(doc(as('alice'), 'users/alice')),
      ),
    ).toBe(0);
    expect(
      await measure('list users/{uid}/memberships (self)', 'allowed', 1, () =>
        getDocs(collection(as('alice'), 'users/alice/memberships')),
      ),
    ).toBe(0);
  });

  it('a company read by a member looks the member document up exactly once', async () => {
    await seed(2, 1);
    expect(
      await measure('get companies/{cid} (employee)', 'allowed', 1, () =>
        getDoc(doc(as('bob'), `companies/${COMPANY_A}`)),
      ),
    ).toBe(1);
    expect(
      await measure('get members/{uid} (employee, own member doc)', 'allowed', 1, () =>
        getDoc(doc(as('bob'), `companies/${COMPANY_A}/members/bob`)),
      ),
    ).toBe(1);
    expect(
      await measure('get billing/subscription (manager)', 'allowed', 1, () =>
        getDoc(doc(as('alice'), `companies/${COMPANY_A}/billing/subscription`)),
      ),
    ).toBe(1);
  });

  it('list queries look it up once per query, whatever the number of results', async () => {
    await seed(3, 1);
    const small = await measure('list members (manager)', 'allowed', 3, () =>
      getDocs(collection(as('alice'), `companies/${COMPANY_A}/members`)),
    );
    const smallAudit = await measure('list auditLog (manager)', 'allowed', 1, () =>
      getDocs(collection(as('alice'), `companies/${COMPANY_A}/auditLog`)),
    );
    await seed(50, 50);
    const large = await measure('list members (manager)', 'allowed', 50, () =>
      getDocs(collection(as('alice'), `companies/${COMPANY_A}/members`)),
    );
    const largeAudit = await measure('list auditLog (manager)', 'allowed', 50, () =>
      getDocs(collection(as('alice'), `companies/${COMPANY_A}/auditLog`)),
    );
    expect([small, large, smallAudit, largeAudit]).toEqual([1, 1, 1, 1]);
  });

  it('denied requests: one lookup when the check runs, none when it short-circuits', async () => {
    await seed(2, 1);
    expect(
      await measure('get companies/{cid} (non-member)', 'denied', 0, () =>
        getDoc(doc(as('dave'), `companies/${COMPANY_A}`)),
      ),
    ).toBe(1);
    expect(
      await measure('get billing/subscription (employee)', 'denied', 0, () =>
        getDoc(doc(as('bob'), `companies/${COMPANY_A}/billing/subscription`)),
      ),
    ).toBe(1);
    expect(
      await measure('get companies/{cid} (cross-tenant manager)', 'denied', 0, () =>
        getDoc(doc(as('carol'), `companies/${COMPANY_A}`)),
      ),
    ).toBe(1);
    // D-096: an employee is refused another member's document and the list, for one lookup.
    expect(
      await measure('get members/{uid} (employee, another member)', 'denied', 0, () =>
        getDoc(doc(as('bob'), `companies/${COMPANY_A}/members/alice`)),
      ),
    ).toBe(1);
    expect(
      await measure('list members (employee)', 'denied', 0, () =>
        getDocs(collection(as('bob'), `companies/${COMPANY_A}/members`)),
      ),
    ).toBe(1);
    expect(
      await measure('get companies/{cid} (unverified email)', 'denied', 0, () =>
        getDoc(doc(as('bob', false), `companies/${COMPANY_A}`)),
      ),
    ).toBe(0);
  });
});
