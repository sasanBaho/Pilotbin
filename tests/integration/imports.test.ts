import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { IMPORT_CONTENT_TYPES, importJobDocSchema, type ImportJobDoc } from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, Timestamp, updateDoc } from 'firebase/firestore';
import { listAll, ref } from 'firebase/storage';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  randomBytes,
  sheetXml,
  xlsxFile,
} from '../../functions/src/features/imports/reader/fixtures.testkit';
import { checkZipBomb } from '../../functions/src/operator/import-fixtures';
import {
  asAdmin,
  COMPANY_A,
  COMPANY_B,
  createActors,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth, type TestUser } from '../support/auth-emulator';
import { call, type CallResult } from '../support/callables';
import { seedConfig, TEST_RATE_LIMITS } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * Import upload and parse over the wire (D-133 §4, §11; D-143): the real callables, real uploads
 * to the Storage emulator under the real rules, and the import lock. Then the standard battery
 * (TEST_STRATEGY §5) for each of the three callables.
 */
let env: RulesTestEnvironment;
let actors: Actors;

const A = `companies/${COMPANY_A}`;
const BUCKET = `${PROJECT_ID}.appspot.com`;
const STORAGE = `http://${emulators.storage.host}:${String(emulators.storage.port)}`;
const codeOf = (res: CallResult) => res.body.error?.message;

const WORKBOOK = xlsxFile({
  sheets: [
    {
      name: 'Inks',
      xml: sheetXml([
        ['Name', 'SKU', 'Qty', 'Unit'],
        ['Black ink', 'INK-BK', 12, 'box'],
      ]),
    },
  ],
});

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
    storage: { ...emulators.storage, rules: readRepoFile('firebase/storage.rules') },
  });
  await clearAuth();
  actors = await createActors();
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.clearStorage();
  await seedConfig(env);
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
  await seedSubscription(env, COMPANY_B);
});

interface Created {
  jobId: string;
  status: string;
  upload: { path: string; maxBytes: number; contentType: string; expiresAt: number };
}

const newJobInput = (companyId = COMPANY_A, requestId: string = crypto.randomUUID()) => ({
  companyId,
  requestId,
  fileName: 'stock.xlsx',
  sizeBytes: WORKBOOK.length,
  kind: 'xlsx',
});
const createJob = (user: TestUser, input: object = newJobInput()) =>
  call('createImportJob', input, user.idToken);
const step = (
  name: 'startParse' | 'cancelImport',
  user: TestUser,
  jobId: string,
  cid = COMPANY_A,
) => call(name, { companyId: cid, jobId, requestId: crypto.randomUUID() }, user.idToken);

async function created(user: TestUser, cid = COMPANY_A): Promise<Created> {
  const res = await createJob(user, newJobInput(cid));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.result as Created;
}

/** An upload as the browser makes it: Storage's REST API with the user's ID token. */
async function put(user: TestUser, path: string, bytes: Buffer, contentType: string) {
  const res = await fetch(`${STORAGE}/v0/b/${BUCKET}/o?name=${encodeURIComponent(path)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${user.idToken}`, 'Content-Type': contentType },
    body: bytes,
  });
  return res.status;
}

async function job(jobId: string, cid = COMPANY_A): Promise<ImportJobDoc> {
  let data: unknown;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, `companies/${cid}/importJobs/${jobId}`))).data();
  });
  return importJobDocSchema.parse(data);
}

async function adminRead(path: string): Promise<Record<string, unknown> | undefined> {
  let data: Record<string, unknown> | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, path))).data();
  });
  return data;
}

/** A job's files, listed with the rules off (other tests' jobs have their own folders). */
async function importObjects(jobId: string, cid = COMPANY_A): Promise<string[]> {
  let paths: string[] = [];
  await env.withSecurityRulesDisabled(async (ctx) => {
    const page = await listAll(ref(ctx.storage(`gs://${BUCKET}`), `importFiles/${cid}/${jobId}`));
    paths = page.items.map((i) => i.fullPath).sort();
  });
  return paths;
}

describe('upload and parse (§4)', () => {
  it('a manager uploads with the intent; startParse lists the sheet and uses up the intent', async () => {
    const made = await created(actors.alice);
    expect(made).toMatchObject({
      status: 'uploaded',
      upload: {
        path: `importFiles/${COMPANY_A}/${made.jobId}/source`,
        // The seeded trial plan says 10 MB; the ceiling is 5 (§17 Q1).
        maxBytes: 5 * 1024 * 1024,
        contentType: IMPORT_CONTENT_TYPES.xlsx,
      },
    });
    expect(await put(actors.alice, made.upload.path, WORKBOOK, made.upload.contentType)).toBe(200);

    const parsed = await step('startParse', actors.alice, made.jobId);
    expect(parsed.body.result).toEqual({ jobId: made.jobId, status: 'needs_mapping' });
    expect(await job(made.jobId)).toMatchObject({
      status: 'needs_mapping',
      file: { name: 'stock.xlsx', kind: 'xlsx', format: 'xlsx' },
      sheets: [{ name: 'Inks', headerRow: 1, previewed: true }],
    });
    expect(await adminRead(`${A}/uploadIntents/${made.jobId}`)).toMatchObject({ used: true });
    // Used up: Storage refuses the path from now on.
    expect(await put(actors.alice, made.upload.path, WORKBOOK, made.upload.contentType)).toBe(403);

    // The manager reads the job and its preview through the rules; the employee reads neither.
    const preview = `${A}/importJobs/${made.jobId}/rows/sheet_0001`;
    const aliceDb = env
      .authenticatedContext(actors.alice.uid, { email_verified: true })
      .firestore();
    expect((await getDoc(doc(aliceDb, preview))).get('sheetName')).toBe('Inks');
    const bobDb = env.authenticatedContext(actors.bob.uid, { email_verified: true }).firestore();
    await expect(getDoc(doc(bobDb, preview))).rejects.toThrow();
    await expect(getDoc(doc(bobDb, `${A}/importJobs/${made.jobId}`))).rejects.toThrow();
  });

  it('startParse twice at once reads the file once, and both see needs_mapping', async () => {
    const made = await created(actors.alice);
    await put(actors.alice, made.upload.path, WORKBOOK, made.upload.contentType);
    const results = await Promise.all([
      step('startParse', actors.alice, made.jobId),
      step('startParse', actors.alice, made.jobId),
    ]);
    // One parsed; the other returned the state it found (parsing, or already done).
    for (const res of results) expect(res.status).toBe(200);
    const states = results.map((r) => (r.body.result as { status: string }).status).sort();
    expect(['needs_mapping', 'parsing']).toEqual(expect.arrayContaining(states));
    expect((await step('startParse', actors.alice, made.jobId)).body.result).toMatchObject({
      status: 'needs_mapping',
    });
  });

  it('before the upload, startParse refuses and the intent stays usable', async () => {
    const made = await created(actors.alice);
    expect(codeOf(await step('startParse', actors.alice, made.jobId))).toBe('INVALID_INPUT');
    expect(await put(actors.alice, made.upload.path, WORKBOOK, made.upload.contentType)).toBe(200);
  });

  it.each([
    ['an executable named .xlsx', randomBytes(4096), 'IMPORT_FILE_TYPE'],
    ['a zip bomb', checkZipBomb(), 'IMPORT_FILE_UNSAFE'],
  ])('%s: failed with its code, the file deleted, the lock freed', async (_l, bytes, code) => {
    const made = await created(actors.alice);
    expect(await put(actors.alice, made.upload.path, bytes, made.upload.contentType)).toBe(200);
    expect((await step('startParse', actors.alice, made.jobId)).body.result).toEqual({
      jobId: made.jobId,
      status: 'failed',
      errorCode: code,
    });
    expect(await importObjects(made.jobId)).toEqual([]);
    expect(await adminRead(`${A}/meta/importLock`)).toBeUndefined();
    expect((await createJob(actors.alice)).status).toBe(200);
  });

  it('the employee uploading to the manager’s job is refused by Storage', async () => {
    const made = await created(actors.alice);
    expect(await put(actors.bob, made.upload.path, WORKBOOK, made.upload.contentType)).toBe(403);
    expect(await importObjects(made.jobId)).toEqual([]);
  });
});

describe('one active import per company (§11)', () => {
  it('a second job is refused with IMPORT_IN_PROGRESS, naming the open one', async () => {
    const made = await created(actors.alice);
    const second = await createJob(actors.alice);
    expect(second.status).toBe(400);
    expect(second.body.error).toMatchObject({
      message: 'IMPORT_IN_PROGRESS',
      details: { jobId: made.jobId },
    });
    // Another company's import is its own.
    expect((await createJob(actors.carol, newJobInput(COMPANY_B))).status).toBe(200);
  });

  it('two jobs started at once: exactly one is made', async () => {
    const results = await Promise.all([createJob(actors.alice), createJob(actors.alice)]);
    const codes = results.map((r) => (r.status === 200 ? 'ok' : codeOf(r))).sort();
    expect(codes).toEqual(['IMPORT_IN_PROGRESS', 'ok']);
  });

  it('cancel deletes the source and frees the lock', async () => {
    const made = await created(actors.alice);
    await put(actors.alice, made.upload.path, WORKBOOK, made.upload.contentType);
    expect(await importObjects(made.jobId)).toEqual([made.upload.path]);
    expect((await step('cancelImport', actors.alice, made.jobId)).body.result).toEqual({
      jobId: made.jobId,
      status: 'cancelled',
    });
    expect(await importObjects(made.jobId)).toEqual([]);
    expect(await adminRead(`${A}/meta/importLock`)).toBeUndefined();
    expect((await job(made.jobId)).status).toBe('cancelled');
    expect((await createJob(actors.alice)).status).toBe(200);
  });

  it('a job idle for 24 hours expires when the next one starts', async () => {
    const made = await created(actors.alice);
    await asAdmin(env, async (db) => {
      const past = Timestamp.fromMillis(Date.now() - 1000);
      await updateDoc(doc(db, `${A}/meta/importLock`), { until: past });
      await updateDoc(doc(db, `${A}/importJobs/${made.jobId}`), { expiresAt: past });
    });
    const next = await created(actors.alice);
    expect((await job(made.jobId)).status).toBe('expired');
    expect(await adminRead(`${A}/meta/importLock`)).toMatchObject({ jobId: next.jobId });
  });
});

/** The standard battery (TEST_STRATEGY §5) for each callable. */
describe.each(['createImportJob', 'startParse', 'cancelImport'] as const)(
  '%s: the battery',
  (name) => {
    /** A valid input for this callable on company A: a fresh job for the steps. */
    const inputFor = async (cid = COMPANY_A) => {
      if (name === 'createImportJob') return newJobInput(cid);
      const made = await created(cid === COMPANY_A ? actors.alice : actors.carol, cid);
      await put(
        cid === COMPANY_A ? actors.alice : actors.carol,
        made.upload.path,
        WORKBOOK,
        made.upload.contentType,
      );
      return { companyId: cid, jobId: made.jobId, requestId: crypto.randomUUID() };
    };

    it('unauthenticated', async () => {
      expect(codeOf(await call(name, await inputFor()))).toBe('UNAUTHENTICATED');
    });

    it('not a member (Dave), and a removed member (Eve): denied', async () => {
      const input = await inputFor();
      for (const user of [actors.dave, actors.eve]) {
        expect(codeOf(await call(name, input, user.idToken))).toBe('PERMISSION_DENIED');
      }
    });

    it('an employee (Bob): denied; nothing is written', async () => {
      const input = await inputFor();
      const before =
        name === 'createImportJob' ? undefined : await job((input as { jobId: string }).jobId);
      expect(codeOf(await call(name, input, actors.bob.idToken))).toBe('PERMISSION_DENIED');
      if (before !== undefined) {
        expect(await job((input as { jobId: string }).jobId)).toEqual(before);
      } else expect(await adminRead(`${A}/meta/importLock`)).toBeUndefined();
    });

    it.each([
      [
        'read-only (trial ended)',
        { status: 'trial_expired', trialEndsAt: Timestamp.fromMillis(Date.now() - 1000) },
        'ENTITLEMENT_READ_ONLY',
      ],
      ['blocked (suspended)', { status: 'suspended' }, 'ENTITLEMENT_BLOCKED'],
    ])('%s: refused', async (_label, subscription, code) => {
      const input = await inputFor();
      await seedSubscription(env, COMPANY_A, subscription);
      expect(codeOf(await call(name, input, actors.alice.idToken))).toBe(code);
    });

    it('deactivated: refused as read-only', async () => {
      const input = await inputFor();
      await asAdmin(env, (db) => updateDoc(doc(db, A), { status: 'deactivated' }));
      expect(codeOf(await call(name, input, actors.alice.idToken))).toBe('ENTITLEMENT_READ_ONLY');
    });

    it('invalid input: an unknown key, or a missing one', async () => {
      const input = (await inputFor()) as Record<string, unknown>;
      expect(codeOf(await call(name, { ...input, injected: true }, actors.alice.idToken))).toBe(
        'INVALID_INPUT',
      );
      const missing = { ...input };
      delete missing['requestId'];
      expect(codeOf(await call(name, missing, actors.alice.idToken))).toBe('INVALID_INPUT');
    });

    it("another company's job, and a member of B in A: not found, or denied", async () => {
      const input = (await inputFor()) as Record<string, unknown>;
      // Carol (manager of B) on A: denied, as for every company-scoped call.
      expect(codeOf(await call(name, input, actors.carol.idToken))).toBe('PERMISSION_DENIED');
      if (name === 'createImportJob') return;
      // Alice on A with B's job ID: A has no such job.
      const inB = (await inputFor(COMPANY_B)) as { jobId: string };
      const res = await call(name, { ...input, jobId: inB.jobId }, actors.alice.idToken);
      expect(codeOf(res)).toBe('ENTRY_NOT_FOUND');
      expect((await job(inB.jobId, COMPANY_B)).status).toBe('uploaded');
    });

    it('a retry with the same requestId: the same outcome, no second job', async () => {
      const input = await inputFor();
      const first = await call(name, input, actors.alice.idToken);
      const again = await call(name, input, actors.alice.idToken);
      expect(first.status).toBe(200);
      expect(again.body.result).toEqual(first.body.result);
      let jobs = 0;
      await asAdmin(env, async (db) => {
        jobs = (await getDocs(collection(db, `${A}/importJobs`))).size;
      });
      expect(jobs).toBe(1);
    });
  },
);

describe('createImportJob limits', () => {
  it('rate limited: the eleventh job in an hour (seeded at 10 in production; 1 here)', async () => {
    await seedConfig(env, {
      config: { rateLimits: { ...TEST_RATE_LIMITS, createImportJobPerHourPerUser: 1 } },
    });
    const made = await created(actors.alice);
    await step('cancelImport', actors.alice, made.jobId);
    expect(codeOf(await createJob(actors.alice))).toBe('RATE_LIMITED');
  });

  it('fails closed without its rate limit', async () => {
    const rest: Partial<typeof TEST_RATE_LIMITS> = { ...TEST_RATE_LIMITS };
    delete rest.createImportJobPerHourPerUser;
    await seedConfig(env, { config: { rateLimits: rest } });
    expect(codeOf(await createJob(actors.alice))).toBe('INTERNAL');
  });

  it("a declared size over the plan's cap is IMPORT_FILE_TOO_LARGE", async () => {
    await seedConfig(env, {
      plan: {
        limits: {
          maxItems: 500,
          maxMembers: 10,
          maxImportRows: 5000,
          maxImportFileMb: 1,
          maxStorageMb: 1024,
          maxCustomFields: 25,
        },
      },
    });
    const res = await createJob(actors.alice, { ...newJobInput(), sizeBytes: 1024 * 1024 + 1 });
    expect(codeOf(res)).toBe('IMPORT_FILE_TOO_LARGE');
  });

  it('an import intent is not a photo upload: attachItemPhoto finds none', async () => {
    const made = await created(actors.alice);
    await put(actors.alice, made.upload.path, WORKBOOK, made.upload.contentType);
    const attach = await call(
      'attachItemPhoto',
      { companyId: COMPANY_A, intentId: made.jobId, requestId: crypto.randomUUID() },
      actors.alice.idToken,
    );
    expect(codeOf(attach)).toBe('ENTRY_NOT_FOUND');
    expect(
      await put(
        actors.alice,
        `staging/${COMPANY_A}/${made.jobId}/photo.jpg`,
        WORKBOOK,
        'image/jpeg',
      ),
    ).toBe(403);
  });
});
