import { beforeEach, describe, expect, it } from 'vitest';

import {
  bucketFor,
  NESTED,
  parseArgs,
  runDeleteCompany,
  type DeleteCompanyIo,
  type DeletionReader,
  type Filter,
} from './delete-company';

/** delete-company (D-177 slice 2): the dry run and --verify against an in-memory reader. */

const A = '0123456789abcdef0123456789abcdef';
const B = 'fedcba9876543210fedcba9876543210';
const EMULATOR = { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' };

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
  c(`companies/${A}`, { name: 'Zebra Signs Ltd', status: 'active' });
  c(`companies/${A}/billing/subscription`, { status: 'trialing' });
  c(`companies/${A}/meta/usage`, { itemCount: 2 });
  const member = (uid: string, role: string, status: string, name: string, email: string) =>
    c(`companies/${A}/members/${uid}`, { role, status, displayName: name, email });
  member('alice', 'manager', 'active', 'Alice Anders', 'alice@zebra.example');
  member('bob', 'employee', 'active', 'Bob Burns', 'bob@zebra.example');
  member('carol', 'employee', 'removed', 'Carol Chen', 'carol@zebra.example');
  for (const uid of ['alice', 'bob', 'carol', 'dave']) c(`users/${uid}`, { displayName: uid });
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
  c(`companies/${A}/importJobs/j1`, { status: 'committing' });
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

function io(docs: Docs, files: StoredFile[], overrides: Partial<DeleteCompanyIo> = {}) {
  return {
    env: EMULATOR,
    isTty: true,
    print: (line: string) => lines.push(line),
    connect: () => {
      connected += 1;
    },
    identity: () => Promise.resolve('owner@example.com'),
    reader: () => fakeReader(docs, files, calls),
    ...overrides,
  } satisfies DeleteCompanyIo;
}
const run = (argv: string[], docs = seed(), files = FILES, overrides = {}) =>
  runDeleteCompany(['--project', 'demo-pilotbin', ...argv], io(docs, files, overrides));
const out = () => lines.join('\n');
const row = (name: string) => lines.find((l) => l.trimStart().startsWith(`${name} `))?.trim();

beforeEach(() => {
  lines = [];
  calls = [];
  connected = 0;
});

describe('arguments and guards: refused before any network call', () => {
  it.each([
    [['--company', A, '--apply'], /--apply is not built yet/],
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

  it('runs only against pilotbin-dev in the cloud (production joins in slice 6, Q13)', async () => {
    const cloud = io(seed(), FILES, { env: {} });
    expect(await runDeleteCompany(['--project', 'pilotbin-prod', '--company', A], cloud)).toBe(1);
    expect(out()).toMatch(/only against pilotbin-dev/);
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

  it('the bucket is the project’s own: the default, or a named one of the same project', () => {
    expect(bucketFor('pilotbin-dev', undefined)).toBe('pilotbin-dev.firebasestorage.app');
    expect(bucketFor('pilotbin-dev', 'pilotbin-dev.appspot.com')).toBe('pilotbin-dev.appspot.com');
    for (const other of ['pilotbin-prod.firebasestorage.app', 'pilotbin-devx.appspot.com', 'x']) {
      expect(() => bucketFor('pilotbin-dev', other), other).toThrow(/own default bucket/);
    }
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
      reader: () => ({
        ...fakeReader(seed(), FILES, calls),
        fields: () =>
          Promise.reject(Object.assign(new Error('alice@zebra.example at /x'), { code: 7 })),
      }),
    });
    expect(await runDeleteCompany(['--project', 'demo-pilotbin', '--company', A], failing)).toBe(1);
    expect(out()).toContain('Failed (7). Nothing was changed.');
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
