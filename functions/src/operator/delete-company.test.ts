import { beforeEach, describe, expect, it } from 'vitest';

import { planFence, UNENDED_IMPORT_STATUSES } from './company-purge';
import {
  NESTED,
  parseArgs,
  resolveBucket,
  runDeleteCompany,
  type DeleteCompanyIo,
  type DeletionReader,
  type DeletionStore,
  type Filter,
} from './delete-company';

/**
 * delete-company (D-177): the dry run, --apply and --verify against an in-memory store. The real
 * Admin store's transaction, recursive deletes and Storage are the emulator suite's
 * (tests/integration/delete-company.test.ts).
 */

const A = '0123456789abcdef0123456789abcdef';
const B = 'fedcba9876543210fedcba9876543210';
const EMULATOR = { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' };
const NOW = Date.UTC(2026, 10, 10, 15);
const MINUTE = 60_000;

type Docs = Map<string, Record<string, unknown>>;
interface StoredFile {
  name: string;
  size: number;
}

/** A read-only fake of the reader port over a map of document paths, recording every call. */
function fakeReader(docs: Docs, files: StoredFile[], calls: string[]): DeletionReader {
  const direct = (col: string) =>
    [...docs.keys()].filter(
      (p) => p.startsWith(`${col}/`) && !p.slice(col.length + 1).includes('/'),
    );
  const matches = (data: Record<string, unknown>, filters: readonly Filter[]) =>
    filters.every((f) =>
      f.op === '==' ? data[f.field] === f.value : (f.value as unknown[]).includes(data[f.field]),
    );
  const nextSegments = (prefix: string) => [
    ...new Set(
      [...docs.keys()]
        .filter((p) => p.startsWith(`${prefix}/`))
        .map((p) => p.slice(prefix.length + 1).split('/')[0] ?? ''),
    ),
  ];
  return {
    exists: (path) => {
      calls.push(`exists ${path}`);
      return Promise.resolve(docs.has(path));
    },
    fields: (path, names) => {
      calls.push(`fields ${path}`);
      const data = docs.get(path);
      return Promise.resolve(
        data === undefined ? undefined : Object.fromEntries(names.map((n) => [n, data[n]])),
      );
    },
    count: (col, filters = []) => {
      calls.push(`count ${col}`);
      return Promise.resolve(direct(col).filter((p) => matches(docs.get(p) ?? {}, filters)).length);
    },
    listDocIds: (col) => {
      calls.push(`listDocIds ${col}`);
      return Promise.resolve(nextSegments(col));
    },
    listCollectionIds: (path) => {
      calls.push(`listCollectionIds ${path}`);
      return Promise.resolve(nextSegments(path));
    },
    members: (cid) => {
      calls.push(`members ${cid}`);
      return Promise.resolve(
        direct(`companies/${cid}/members`).map((p) => ({
          uid: p.split('/').at(-1) ?? '',
          role: String(docs.get(p)?.['role']),
          status: String(docs.get(p)?.['status']),
        })),
      );
    },
    mirrorScan: (cid) => {
      calls.push(`mirrorScan ${cid}`);
      const users = nextSegments('users');
      return Promise.resolve({
        users: users.length,
        mirrors: users.filter((u) => docs.has(`users/${u}/memberships/${cid}`)).length,
      });
    },
    storage: (prefix) => {
      calls.push(`storage ${prefix}`);
      const found = files.filter((f) => f.name.startsWith(prefix));
      return Promise.resolve({
        files: found.length,
        bytes: found.reduce((sum, f) => sum + f.size, 0),
      });
    },
  };
}

/** Writes the fake store made, in order (`delete <path>`, `fence`, …). */
let writes: string[];

/**
 * The store: the reader plus the fence (planFence over what it reads, then its writes) and the
 * purge's deletes. `failOn` makes one phase throw once (a crash).
 */
function fakeStore(
  docs: Docs,
  files: StoredFile[],
  calls: string[],
  failOn: { phase: string; times: number } = { phase: '', times: 0 },
): DeletionStore {
  const remove = (prefix: string) => {
    let n = 0;
    for (const path of [...docs.keys()]) {
      if (path.startsWith(prefix)) {
        docs.delete(path);
        writes.push(`delete ${path}`);
        n += 1;
      }
    }
    return n;
  };
  const fail = (phase: string) => {
    if (failOn.phase === phase && failOn.times > 0) {
      failOn.times -= 1;
      throw Object.assign(new Error('Deadline exceeded for alice@zebra.example'), { code: 4 });
    }
  };
  const reader = fakeReader(docs, files, calls);
  return {
    ...reader,
    fence: (input) => {
      const cid = input.companyId;
      const company = docs.get(`companies/${cid}`);
      const tomb = docs.get(`deletedCompanies/${cid}`);
      const jobs = [...docs.entries()]
        .filter(
          ([path, data]) =>
            path.startsWith(`companies/${cid}/importJobs/`) &&
            path.split('/').length === 4 &&
            (UNENDED_IMPORT_STATUSES as readonly unknown[]).includes(data['status']),
        )
        .map(([path, data]) => ({
          id: path.split('/')[3] ?? '',
          status: String(data['status']),
          lastMovedMs: Number(data['lastMovedMs'] ?? 0),
        }));
      const createdBy = company?.['createdBy'] as string | undefined;
      const creator = createdBy === undefined ? undefined : docs.get(`users/${createdBy}`);
      const plan = planFence(
        {
          company:
            company === undefined ? undefined : { status: String(company['status']), createdBy },
          tombstone:
            tomb === undefined
              ? undefined
              : { status: String(tomb['status']), phase: String(tomb['phase']) },
          jobs,
          creatorCount: creator?.['companiesCreatedCount'] as number | undefined,
        },
        input.nowMs,
      );
      if (plan.kind !== 'fence') return Promise.resolve(plan);
      writes.push('fence');
      docs.set(`companies/${cid}`, { ...company, status: 'deletion_pending' });
      for (const id of plan.cancelJobs) {
        const path = `companies/${cid}/importJobs/${id}`;
        docs.set(path, { ...docs.get(path), status: 'cancelled' });
        writes.push(`cancel ${id}`);
      }
      if (plan.creatorCount !== undefined && createdBy !== undefined) {
        docs.set(`users/${createdBy}`, { ...creator, companiesCreatedCount: plan.creatorCount });
      }
      docs.set(`deletedCompanies/${cid}`, {
        status: 'purging',
        phase: 'mirrors',
        reasonCode: input.reasonCode,
        counts: {},
      });
      const audits = [...docs.keys()].filter((k) => k.startsWith('operatorAuditLog/')).length;
      docs.set(`operatorAuditLog/op${String(audits + 1)}`, {
        action: 'operator.company_deleted',
        companyId: cid,
        operatorEmail: input.operatorEmail,
        reasonCode: input.reasonCode,
        counts: input.counts,
      });
      return Promise.resolve(plan);
    },
    tombstone: (cid) => {
      const tomb = docs.get(`deletedCompanies/${cid}`);
      return Promise.resolve(
        tomb === undefined
          ? undefined
          : { status: String(tomb['status']), phase: String(tomb['phase']) },
      );
    },
    deleteMirrors: async (cid) => {
      fail('mirrors');
      let n = 0;
      for (const uid of await reader.listDocIds(`companies/${cid}/members`)) {
        n += remove(`users/${uid}/memberships/${cid}`);
      }
      return n;
    },
    deleteSubcollection: (cid, name) => {
      fail(name);
      return Promise.resolve(remove(`companies/${cid}/${name}/`));
    },
    deleteCompanyDoc: (cid) => {
      fail('company');
      const existed = docs.delete(`companies/${cid}`);
      if (existed) writes.push(`delete companies/${cid}`);
      return Promise.resolve(existed ? 1 : 0);
    },
    deleteStorage: (prefix) => {
      fail('storage');
      const before = files.length;
      for (let i = files.length - 1; i >= 0; i -= 1) {
        if (files[i]?.name.startsWith(prefix) === true) files.splice(i, 1);
      }
      writes.push(`storage ${prefix}`);
      return Promise.resolve(before - files.length);
    },
    checkpoint: (cid, next) => {
      const tomb = docs.get(`deletedCompanies/${cid}`) ?? {};
      docs.set(`deletedCompanies/${cid}`, {
        ...tomb,
        phase: next.phase,
        counts: { ...(tomb['counts'] as object), ...next.counts },
        ...(next.done ? { status: 'done', finishedAt: next.nowMs } : {}),
      });
      return Promise.resolve();
    },
  };
}

/** Recognisable personal data that must never be printed. */
const SECRETS = [
  'Zebra Signs Ltd',
  'Alice Anders',
  'Bob Burns',
  'Carol Chen',
  'alice@zebra.example',
  'bob@zebra.example',
  'erin@zebra.example',
  'Gloss vinyl secret',
  'Lakeview banner job',
  'Sam Supplier',
  'sam@supplier.example',
  '555-0100',
  'Please count the vinyl',
];

function seed(): Docs {
  const d: Docs = new Map();
  const c = (path: string, data: Record<string, unknown> = {}) => d.set(path, data);
  // Company A: everything, with personal data in it.
  c(`companies/${A}`, { name: 'Zebra Signs Ltd', status: 'active', createdBy: 'alice' });
  c(`companies/${A}/billing/subscription`, { status: 'trialing' });
  c(`companies/${A}/meta/usage`, { itemCount: 2 });
  const member = (uid: string, role: string, status: string, name: string, email: string) =>
    c(`companies/${A}/members/${uid}`, { role, status, displayName: name, email });
  member('alice', 'manager', 'active', 'Alice Anders', 'alice@zebra.example');
  member('bob', 'employee', 'active', 'Bob Burns', 'bob@zebra.example');
  member('carol', 'employee', 'removed', 'Carol Chen', 'carol@zebra.example');
  for (const uid of ['alice', 'bob', 'carol', 'dave']) c(`users/${uid}`, { displayName: uid });
  c('users/alice', { displayName: 'alice', companiesCreatedCount: 2 });
  c(`users/alice/memberships/${A}`, { status: 'active' });
  c(`users/bob/memberships/${A}`, { status: 'active' });
  c(`users/bob/memberships/${B}`, { status: 'active' });
  c(`users/carol/memberships/${A}`, { status: 'removed' });
  c(`users/dave/memberships/${B}`, { status: 'active' });
  c(`companies/${A}/invites/inv1`, { email: 'erin@zebra.example', status: 'pending' });
  c(`companies/${A}/items/i1`, { name: 'Gloss vinyl secret' });
  c(`companies/${A}/items/i2`, { name: 'Coroplast' });
  for (const id of ['m1', 'm2', 'm3']) {
    c(`companies/${A}/stockMovements/${id}`, {
      performedByName: 'Alice Anders',
      note: 'Lakeview banner job',
    });
  }
  c(`companies/${A}/purchaseRequests/r1`, { status: 'pending' });
  c(`companies/${A}/purchaseRequests/r1/history/0001_reported`, { actorName: 'Bob Burns' });
  c(`companies/${A}/purchaseRequests/r1/history/0002_follow_up`, { actorName: 'Bob Burns' });
  c(`companies/${A}/purchaseRequests/r2`, { status: 'received' });
  c(`companies/${A}/purchaseRequests/r2/history/0001_reported`, { actorName: 'Bob Burns' });
  // A commit that stalled 30 minutes ago: the fence cancels it (a recent one is refused).
  c(`companies/${A}/importJobs/j1`, { status: 'committing', lastMovedMs: NOW - 30 * MINUTE });
  c(`companies/${A}/importJobs/j1/rows/create_0001`, {});
  c(`companies/${A}/importJobs/j1/rows/create_0002`, {});
  c(`companies/${A}/importJobs/j2`, { status: 'preview_ready' });
  c(`companies/${A}/importJobs/j2/rows/sheet_0001`, {});
  // A job document already gone, its rows left: still counted (listDocIds sees the parent).
  c(`companies/${A}/importJobs/j3/rows/sheet_0001`, {});
  c(`companies/${A}/confirmRequests/q1`, { status: 'open', message: 'Please count the vinyl' });
  c(`companies/${A}/confirmRequests/q1/requestItems/i1`, { status: 'open' });
  c(`companies/${A}/confirmRequests/q1/requestItems/i2`, { status: 'open' });
  c(`companies/${A}/itemCosts/i1`, { unitCostMinor: 100 });
  c(`companies/${A}/itemCosts/i1/costHistory/0001`, {});
  c(`companies/${A}/itemCosts/i1/costHistory/0002`, {});
  c(`companies/${A}/suppliers/s1`, {
    contactName: 'Sam Supplier',
    email: 'sam@supplier.example',
    phone: '555-0100',
  });
  for (const id of ['a1', 'a2', 'a3', 'a4']) {
    c(`companies/${A}/auditLog/${id}`, { actorName: 'Alice Anders' });
  }
  // Company B: another tenant, never counted.
  c(`companies/${B}`, { name: 'Other Co', status: 'active' });
  c(`companies/${B}/members/dave`, { role: 'manager', status: 'active' });
  for (let i = 0; i < 5; i += 1) c(`companies/${B}/items/b${String(i)}`, {});
  for (let i = 0; i < 7; i += 1) c(`companies/${B}/stockMovements/b${String(i)}`, {});
  return d;
}

const FILES: StoredFile[] = [
  { name: `companies/${A}/items/i1/photos/x/photo.jpg`, size: 2048 },
  { name: `companies/${A}/items/i1/photos/x/thumb.jpg`, size: 512 },
  { name: `importFiles/${A}/j1/source`, size: 1000 },
  { name: `companies/${B}/items/b1/photos/y/photo.jpg`, size: 9999 },
  { name: `staging/${B}/z/photo.jpg`, size: 9999 },
];

let lines: string[];
let calls: string[];
let connected: number;
let prompts: string[];

const WEB_APPS = {
  'pilotbin-dev': { storageBucket: 'pilotbin-dev.firebasestorage.app' },
  'pilotbin-prod': { storageBucket: 'pilotbin-prod.firebasestorage.app' },
};

function io(
  docs: Docs,
  files: StoredFile[],
  overrides: Partial<DeleteCompanyIo> = {},
  answer = `delete ${A.slice(0, 8)}`,
  failOn?: { phase: string; times: number },
): DeleteCompanyIo {
  return {
    env: EMULATOR,
    isTty: true,
    print: (line: string) => lines.push(line),
    prompt: (question: string) => {
      prompts.push(question);
      return Promise.resolve(answer);
    },
    connect: () => {
      connected += 1;
    },
    identity: () => Promise.resolve('owner@example.com'),
    store: () => fakeStore(docs, files, calls, failOn),
    webApps: WEB_APPS,
    now: () => NOW,
    requestId: () => '8f14e45f-ceea-467a-9575-0a0a0a0a0a0a',
    ...overrides,
  };
}
const run = (argv: string[], docs = seed(), files = [...FILES], overrides = {}) =>
  runDeleteCompany(['--project', 'demo-pilotbin', ...argv], io(docs, files, overrides));
const out = () => lines.join('\n');
const row = (name: string) => lines.find((l) => l.trimStart().startsWith(`${name} `))?.trim();

beforeEach(() => {
  lines = [];
  calls = [];
  connected = 0;
  prompts = [];
  writes = [];
});

describe('arguments and guards: refused before any network call', () => {
  it.each([
    [['--company', A, '--apply'], /--apply needs --reason/],
    [['--company', A, '--apply', '--verify', '--reason', 'test_data'], /Usage/],
    [['--company', A, '--apply', '--apply', '--reason', 'test_data'], /Usage/],
    [['--company', A, '--max-writes', '10'], /Usage/],
    [['--company', A, '--apply', '--reason', 'test_data', '--max-writes', '0'], /--max-writes/],
    [['--company', A, '--apply', '--reason', 'test_data', '--max-writes', '501'], /--max-writes/],
    [['--company', A, '--apply', '--reason', 'test_data', '--max-writes', '2.5'], /--max-writes/],
    [[], /Usage/],
    [['--company', 'nope'], /company ID/],
    [['--company', A.toUpperCase()], /company ID/],
    [['--company', A, '--reason', 'because'], /--reason must be one of/],
    [['--company', A, '--requester', 'not-an-email'], /email address/],
    [['--company', A, '--verify', '--requester', 'a@b.co'], /Usage/],
    [['--company', A, '--verify', '--reason', 'test_data'], /Usage/],
    [['--company', A, '--force', 'yes'], /Usage/],
    [['--company', A, '--company', A], /Usage/],
  ])('%j', async (argv, message) => {
    expect(await run(argv)).toBe(1);
    expect(out()).toMatch(message);
    expect(connected).toBe(0);
    expect(calls).toEqual([]);
  });

  it('runs only against pilotbin-dev in the cloud, --apply too (production joins in slice 6, Q13)', async () => {
    for (const extra of [[], ['--apply', '--reason', 'test_data'], ['--verify']]) {
      const cloud = io(seed(), FILES, { env: {} });
      expect(
        await runDeleteCompany(['--project', 'pilotbin-prod', '--company', A, ...extra], cloud),
      ).toBe(1);
    }
    expect(out()).toMatch(/only against pilotbin-dev/);
    expect(connected).toBe(0);
    expect(prompts).toEqual([]);
  });

  it('--apply needs an interactive terminal, checked before any network call', async () => {
    const noTty = io(seed(), FILES, { isTty: false });
    expect(
      await runDeleteCompany(
        ['--project', 'demo-pilotbin', '--company', A, '--apply', '--reason', 'test_data'],
        noTty,
      ),
    ).toBe(1);
    expect(out()).toMatch(/interactive terminal/);
    expect(connected).toBe(0);
  });

  it('refuses a key file, and a demo project outside the emulator', async () => {
    const keyFile = io(seed(), FILES, { env: { GOOGLE_APPLICATION_CREDENTIALS: '/k.json' } });
    expect(await runDeleteCompany(['--project', 'pilotbin-dev', '--company', A], keyFile)).toBe(1);
    const noEmulator = io(seed(), FILES, { env: {} });
    expect(await runDeleteCompany(['--project', 'demo-pilotbin', '--company', A], noEmulator)).toBe(
      1,
    );
    expect(connected).toBe(0);
  });

  it('in the cloud, says who is running it', async () => {
    const cloud = io(seed(), FILES, { env: {} });
    expect(await runDeleteCompany(['--project', 'pilotbin-dev', '--company', A], cloud)).toBe(0);
    expect(lines[1]).toBe('Running as owner@example.com');
  });

  it('the bucket comes from firebase/web-apps.json in the cloud, never assumed', () => {
    const dev = { mode: 'cloud', project: 'pilotbin-dev' } as const;
    expect(resolveBucket(dev, undefined, WEB_APPS)).toBe('pilotbin-dev.firebasestorage.app');
    expect(resolveBucket(dev, 'pilotbin-dev.firebasestorage.app', WEB_APPS)).toBe(
      'pilotbin-dev.firebasestorage.app',
    );
    expect(() => resolveBucket(dev, 'pilotbin-dev.appspot.com', WEB_APPS)).toThrow(
      /differs from pilotbin-dev's bucket/,
    );
    // No entry: --bucket is required, and must still be the project's own.
    expect(() => resolveBucket(dev, undefined, {})).toThrow(/--bucket is required/);
    expect(resolveBucket(dev, 'pilotbin-dev.appspot.com', {})).toBe('pilotbin-dev.appspot.com');
    for (const other of ['pilotbin-prod.firebasestorage.app', 'pilotbin-devx.appspot.com', 'x']) {
      expect(() => resolveBucket(dev, other, {}), other).toThrow(/own bucket/);
    }
    const emu = { mode: 'emulator', project: 'demo-pilotbin' } as const;
    expect(resolveBucket(emu, undefined, WEB_APPS)).toBe('demo-pilotbin.appspot.com');
  });

  it('the repo records dev’s bucket (the tools read it from there)', async () => {
    const { readFileSync } = await import('node:fs');
    const recorded = JSON.parse(
      readFileSync(new URL('../../../firebase/web-apps.json', import.meta.url), 'utf8'),
    ) as Record<string, { storageBucket?: string }>;
    expect(recorded['pilotbin-dev']?.storageBucket).toBe('pilotbin-dev.firebasestorage.app');
  });

  it('normalises the requester’s email, as the forms do', () => {
    expect(parseArgs(['--company', A, '--requester', ' Alice@Zebra.EXAMPLE ']).requester).toBe(
      'alice@zebra.example',
    );
  });
});

describe('the dry run: counts only', () => {
  it('counts every collection in purge order, nested ones and orphans included', async () => {
    expect(await run(['--company', A, '--reason', 'user_request'])).toBe(0);
    expect(row('mirrors')).toBe('mirrors            3');
    expect(row('invites')).toBe('invites            1');
    expect(row('members')).toBe('members            3');
    expect(row('confirmRequests')).toBe('confirmRequests    1 + 2 requestItems');
    expect(row('purchaseRequests')).toBe('purchaseRequests   2 + 3 history');
    expect(row('importJobs')).toBe('importJobs         2 + 4 rows');
    expect(row('itemCosts')).toBe('itemCosts          1 + 2 costHistory');
    expect(row('stockMovements')).toBe('stockMovements     3');
    expect(row('items')).toBe('items              2');
    expect(row('auditLog')).toBe('auditLog           4');
    expect(row('company')).toBe('company            1');
    expect(out()).toContain('Total: 37 documents and 3 files.');
    expect(out()).toContain('Dry run: nothing was deleted.');
    expect(out()).not.toContain('No --reason given');
  });

  it('lists the phases in the shared order, every subcollection once', async () => {
    await run(['--company', A]);
    const start = lines.indexOf('Documents to delete, in purge order:');
    const names = lines
      .slice(start + 1, lines.indexOf('Storage:'))
      .map((l) => l.trim().split(' ')[0]);
    expect(names.slice(0, 3)).toEqual(['mirrors', 'invites', 'members']);
    expect(names.slice(-2)).toEqual(['auditLog', 'company']);
    expect(new Set(names).size).toBe(names.length);
  });

  it('never counts another company: B’s items, movements and files stay out', async () => {
    await run(['--company', A]);
    expect(row('items')).toBe('items              2');
    expect(row('stockMovements')).toBe('stockMovements     3');
    expect(out()).toContain(`companies/${A}/`);
    expect(out()).not.toContain(B);
    expect(calls.some((c) => c.includes(B))).toBe(false);
  });

  it('members, open work and Storage, as counts', async () => {
    await run(['--company', A]);
    expect(out()).toContain(
      'Members: 2 active (1 manager, 1 employee), 1 removed; 1 member also in other companies.',
    );
    expect(out()).toContain(
      'Open work: 1 import committing, 1 other open import, 1 open restock request, 1 open stock count request.',
    );
    expect(out()).toMatch(/A committing import must finish/);
    expect(out()).toMatch(new RegExp(`companies/${A}/\\s+2 files, 2.5 KB`));
    expect(out()).toMatch(new RegExp(`importFiles/${A}/\\s+1 file, 1000 B`));
    expect(out()).toContain('No --reason given: --apply will need one.');
  });

  it('prints no personal data: no name, email, note, item, supplier or the company’s name', async () => {
    await run(['--company', A, '--requester', 'alice@zebra.example']);
    await run(['--company', A, '--verify']);
    for (const secret of SECRETS) expect(out(), secret).not.toContain(secret);
  });

  it('reads members by role and status only, through the port (no email or name fetched)', async () => {
    await run(['--company', A]);
    expect(calls).toContain(`members ${A}`);
    expect(calls.some((c) => c.startsWith(`fields companies/${A}/members/`))).toBe(false);
  });

  it('answers the requester check yes or no only (Q6)', async () => {
    await run(['--company', A, '--requester', ' Alice@Zebra.example ']);
    expect(out()).toContain('Requester: is an active manager of this company.');
    lines = [];
    await run(['--company', A, '--requester', 'bob@zebra.example']);
    expect(out()).toContain('Requester: is NOT an active manager of this company.');
    lines = [];
    await run(['--company', A, '--requester', 'carol@zebra.example']);
    expect(out()).toMatch(/is NOT an active manager.*Do not delete/);
  });

  it('an unknown company ID: says so and exits 1', async () => {
    expect(await run(['--company', 'a'.repeat(32)])).toBe(1);
    expect(out()).toContain('No company with that ID.');
  });

  it('a company already being deleted: shows the tombstone, still counts what is left', async () => {
    const docs = seed();
    docs.set(`deletedCompanies/${A}`, { status: 'purging', phase: 'items' });
    expect(await run(['--company', A], docs)).toBe(0);
    expect(out()).toContain('already being deleted: tombstone purging, next phase items');
  });

  it('a stray Firestore failure prints only its code, never its message', async () => {
    const failing = io(seed(), FILES, {
      store: () => ({
        ...fakeStore(seed(), [...FILES], calls),
        fields: () =>
          Promise.reject(Object.assign(new Error('alice@zebra.example at /x'), { code: 7 })),
      }),
    });
    expect(await runDeleteCompany(['--project', 'demo-pilotbin', '--company', A], failing)).toBe(1);
    expect(out()).toContain('Failed (7). Nothing more was changed');
    expect(out()).not.toContain('alice@');
  });
});

describe('--verify: exit 0 only when nothing is left', () => {
  /** What a finished purge leaves: B, the other users, A's tombstone. */
  function cleaned(): Docs {
    const docs = new Map([...seed()].filter(([path]) => !path.includes(A)));
    docs.set(`deletedCompanies/${A}`, { status: 'done', phase: 'storage' });
    return docs;
  }
  const cleanFiles = FILES.filter((f) => !f.name.includes(A));

  it('a live company is not clean', async () => {
    expect(await run(['--company', A, '--verify'])).toBe(1);
    expect(out()).toContain('Not clean:');
    expect(out()).toContain('the company document still exists');
    expect(out()).toContain('no tombstone (deletedCompanies) for this company');
    expect(out()).toMatch(/3 membership mirrors left/);
  });

  it('a finished deletion is clean, and B is untouched', async () => {
    expect(await run(['--company', A, '--verify'], cleaned(), cleanFiles)).toBe(0);
    expect(out()).toContain('Clean: nothing of this company is left.');
    expect(out()).toContain("4 users' memberships");
  });

  it.each([
    [
      'an orphan movement',
      (d: Docs) => d.set(`companies/${A}/stockMovements/m1`, {}),
      /documents left: 1 stockMovements/,
    ],
    [
      'orphan rows under a deleted job',
      (d: Docs) => d.set(`companies/${A}/importJobs/j9/rows/sheet_0001`, {}),
      /documents left: 0 importJobs \+ 1 rows/,
    ],
    ['a mirror', (d: Docs) => d.set(`users/bob/memberships/${A}`, {}), /1 membership mirror left/],
    [
      'a tombstone still purging',
      (d: Docs) => d.set(`deletedCompanies/${A}`, { status: 'purging' }),
      /the tombstone says purging, not done/,
    ],
  ])('%s is not clean', async (_name, change, message) => {
    const docs = cleaned();
    change(docs);
    expect(await run(['--company', A, '--verify'], docs, cleanFiles)).toBe(1);
    expect(out()).toMatch(message);
  });

  it('a file left in staging is not clean', async () => {
    const files = [...cleanFiles, { name: `staging/${A}/i/thumb.jpg`, size: 10 }];
    expect(await run(['--company', A, '--verify'], cleaned(), files)).toBe(1);
    expect(out()).toContain(`1 file left under staging/${A}/`);
  });
});

describe('nested collections come from the registry', () => {
  it('maps each parent to its subcollection', () => {
    expect(Object.fromEntries(NESTED)).toEqual({
      confirmRequests: ['requestItems'],
      purchaseRequests: ['history'],
      itemCosts: ['costHistory'],
      importJobs: ['rows'],
    });
  });
});

describe('--apply (slice 3): the confirmation, the fence, the purge, resume', () => {
  const APPLY = ['--company', A, '--apply', '--reason', 'test_data'];
  const applyWith = (
    docs: Docs,
    files: StoredFile[],
    argv: string[] = APPLY,
    answer = `delete ${A.slice(0, 8)}`,
    failOn?: { phase: string; times: number },
  ) =>
    runDeleteCompany(['--project', 'demo-pilotbin', ...argv], io(docs, files, {}, answer, failOn));
  const snapshot = (docs: Docs) => JSON.stringify([...docs.entries()].sort());
  const ofB = (docs: Docs) =>
    JSON.stringify([...docs.entries()].filter(([p]) => p.includes(B)).sort());

  it('a wrong confirmation writes nothing', async () => {
    const docs = seed();
    const before = snapshot(docs);
    expect(await applyWith(docs, [...FILES], APPLY, 'delete')).toBe(1);
    expect(prompts).toEqual([`Type "delete ${A.slice(0, 8)}" to delete this company: `]);
    expect(out()).toContain('Not confirmed. Nothing was deleted.');
    expect(snapshot(docs)).toBe(before);
    expect(writes).toEqual([]);
  });

  it('a customer’s request needs an active manager as requester (Q6), before any write', async () => {
    const forReason = (reason: string, ...extra: string[]) => [
      '--company',
      A,
      '--apply',
      '--reason',
      reason,
      ...extra,
    ];
    for (const reason of ['user_request', 'owner_request']) {
      expect(await applyWith(seed(), [...FILES], forReason(reason))).toBe(1);
      expect(out()).toContain(`--reason ${reason} needs --requester`);
      expect(
        await applyWith(seed(), [...FILES], forReason(reason, '--requester', 'bob@zebra.example')),
      ).toBe(1);
      expect(out()).toContain('the requester is not an active manager');
    }
    expect(prompts).toEqual([]);
    expect(writes).toEqual([]);
    const docs = seed();
    expect(
      await applyWith(
        docs,
        [...FILES],
        forReason('user_request', '--requester', 'alice@zebra.example'),
      ),
    ).toBe(0);
    expect(docs.has(`companies/${A}`)).toBe(false);
  });

  it('refuses while an import is committing and moved in the last 15 minutes (§4.4)', async () => {
    const docs = seed();
    docs.set(`companies/${A}/importJobs/j1`, { status: 'committing', lastMovedMs: NOW - MINUTE });
    const before = snapshot(docs);
    expect(await applyWith(docs, [...FILES])).toBe(1);
    expect(out()).toMatch(/an import is committing and moved in the last 15 minutes/);
    expect(snapshot(docs)).toBe(before);
    expect(writes).toEqual([]);
  });

  it('deletes everything of A and nothing else; tombstone, audit entry and the slot (Q8)', async () => {
    const docs = seed();
    const files = [...FILES];
    const bBefore = ofB(docs);
    expect(await applyWith(docs, files)).toBe(0);
    expect(out()).toContain('Fenced: the company is blocked');
    expect(out()).toContain('Deleted. Run --verify');
    // Nothing of A is left, except its tombstone and the operator entry.
    const left = [...docs.keys()].filter((p) => p.includes(A));
    expect(left).toEqual([`deletedCompanies/${A}`]);
    expect(files.filter((f) => f.name.includes(A))).toEqual([]);
    // B and every user are untouched; bob keeps his membership of B.
    expect(ofB(docs)).toBe(bBefore);
    expect(files.filter((f) => f.name.includes(B))).toHaveLength(2);
    for (const uid of ['alice', 'bob', 'carol', 'dave'])
      expect(docs.has(`users/${uid}`)).toBe(true);
    // The fence cancelled the stalled and the open import before the purge.
    expect(writes.slice(0, 3)).toEqual(['fence', 'cancel j1', 'cancel j2']);
    expect(docs.get('users/alice')?.['companiesCreatedCount']).toBe(1);
    const tomb = docs.get(`deletedCompanies/${A}`);
    expect(tomb).toMatchObject({ status: 'done', phase: 'storage', reasonCode: 'test_data' });
    expect(tomb?.['counts']).toMatchObject({ mirrors: 3, items: 2, stockMovements: 3, storage: 3 });
    expect(docs.get('operatorAuditLog/op1')).toMatchObject({
      action: 'operator.company_deleted',
      companyId: A,
      operatorEmail: 'emulator-operator@example.com',
      reasonCode: 'test_data',
    });
    for (const secret of SECRETS) {
      expect(JSON.stringify(tomb), secret).not.toContain(secret);
      expect(JSON.stringify(docs.get('operatorAuditLog/op1')), secret).not.toContain(secret);
      expect(out(), secret).not.toContain(secret);
    }
    // And --verify agrees.
    lines = [];
    expect(await run(['--company', A, '--verify'], docs, files)).toBe(0);
  });

  it('the purge runs the shared phases in order: mirrors first, the audit log, company, storage last', async () => {
    await applyWith(seed(), [...FILES]);
    const done = lines
      .filter((l) => l.startsWith('  deleted '))
      .map((l) => l.trim().split(/\s+/)[1]);
    expect(done[0]).toBe('mirrors');
    expect(done.slice(-3)).toEqual(['auditLog', 'company', 'storage']);
  });

  it('a crash halfway stops with the company blocked; the same command resumes and finishes', async () => {
    const docs = seed();
    const files = [...FILES];
    expect(
      await applyWith(docs, files, APPLY, `delete ${A.slice(0, 8)}`, { phase: 'items', times: 1 }),
    ).toBe(1);
    expect(out()).toContain('Stopped during phase items (4). The company stays blocked');
    expect(out()).not.toContain('alice@');
    expect(docs.get(`companies/${A}`)?.['status']).toBe('deletion_pending');
    expect(docs.get(`deletedCompanies/${A}`)).toMatchObject({ status: 'purging', phase: 'items' });
    expect(docs.has(`companies/${A}/stockMovements/m1`)).toBe(false);
    expect(docs.has(`companies/${A}/items/i1`)).toBe(true);
    // The resume: the dry run again, the confirmation again, no second fence or audit entry.
    lines = [];
    prompts = [];
    writes = [];
    expect(await applyWith(docs, files)).toBe(0);
    expect(prompts).toEqual([`Type "delete ${A.slice(0, 8)}" to resume deleting this company: `]);
    expect(out()).toContain('Resuming the purge at phase items.');
    expect(writes).not.toContain('fence');
    expect([...docs.keys()].filter((k) => k.startsWith('operatorAuditLog/'))).toEqual([
      'operatorAuditLog/op1',
    ]);
    expect([...docs.keys()].filter((p) => p.includes(A))).toEqual([`deletedCompanies/${A}`]);
    expect(docs.get('users/alice')?.['companiesCreatedCount']).toBe(1);
  });

  it('a resume does not ask for the requester again (it was checked when it started)', async () => {
    const docs = seed();
    const files = [...FILES];
    const argv = [
      '--company',
      A,
      '--apply',
      '--reason',
      'user_request',
      '--requester',
      'alice@zebra.example',
    ];
    await applyWith(docs, files, argv, `delete ${A.slice(0, 8)}`, { phase: 'mirrors', times: 1 });
    lines = [];
    expect(
      await applyWith(docs, files, ['--company', A, '--apply', '--reason', 'user_request']),
    ).toBe(0);
  });

  it('an already deleted company: says so, writes nothing', async () => {
    const docs = new Map([[`deletedCompanies/${A}`, { status: 'done', phase: 'storage' }]]);
    expect(await applyWith(docs, [])).toBe(0);
    expect(out()).toContain('already deleted');
    expect(writes).toEqual([]);
  });

  it('an unknown company: refused, nothing written', async () => {
    expect(
      await applyWith(
        new Map(),
        [],
        ['--company', 'a'.repeat(32), '--apply', '--reason', 'test_data'],
      ),
    ).toBe(1);
    expect(writes).toEqual([]);
  });
});
