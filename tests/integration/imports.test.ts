import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  IMPORT_CONTENT_TYPES,
  importJobDocSchema,
  RATE_LIMITS,
  windowIndex,
  type ImportJobDoc,
} from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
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
import { clearAllStorage } from '../support/storage';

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
  await clearAllStorage(env);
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

// --- Slice 4: the preview, the report and saved mappings (D-144) -------------------------------

const PREVIEW_BOOK = xlsxFile({
  sheets: [
    {
      name: 'Inks',
      xml: sheetXml([
        ['Name', 'SKU', 'Qty', 'Unit'],
        ['Cyan ink', 'INK-CY', 4, 'each'],
        ['Magenta ink', 'INK-MG', 5, 'each'],
        ['Black ink', 'INK-BK', 12, 'box'],
      ]),
    },
  ],
});
const CONFIG = {
  sheetName: 'Inks',
  headerRow: 1,
  mapping: { name: 0, sku: 1, quantity: 2, unit: 3 },
  matchKey: 'sku',
  existing: 'update',
  createNew: true,
  quantityMode: 'set',
  decimalSeparator: '.',
  unknownRefs: 'create',
};

/** A job at the Columns step, with the workbook (PREVIEW_BOOK by default) uploaded and parsed. */
async function parsedJob(
  user: TestUser = actors.alice,
  cid = COMPANY_A,
  book: Buffer = PREVIEW_BOOK,
): Promise<string> {
  const res = await call(
    'createImportJob',
    { ...newJobInput(cid), sizeBytes: book.length },
    user.idToken,
  );
  const made = res.body.result as Created;
  expect(await put(user, made.upload.path, book, made.upload.contentType)).toBe(200);
  expect((await step('startParse', user, made.jobId, cid)).body.result).toMatchObject({
    status: 'needs_mapping',
  });
  return made.jobId;
}
const previewInput = (jobId: string, cid = COMPANY_A, config: object = CONFIG) => ({
  companyId: cid,
  jobId,
  requestId: crypto.randomUUID(),
  config,
});

async function magentaInk(): Promise<string> {
  const res = await call(
    'createItem',
    {
      companyId: COMPANY_A,
      requestId: crypto.randomUUID(),
      item: {
        name: 'Magenta ink',
        sku: 'INK-MG',
        categoryId: null,
        supplierId: null,
        locationId: null,
        unit: { label: 'each' },
        precision: 0,
        quantity: 3,
        minQuantity: null,
        custom: {},
      },
    },
    actors.alice.idToken,
  );
  expect(res.status).toBe(200);
  return (res.body.result as { id: string }).id;
}

describe('runPreview over the wire (§6)', () => {
  it('classifies the rows, stores row documents the manager reads, and writes no item', async () => {
    const itemId = await magentaInk();
    const before = await adminRead(`${A}/items/${itemId}`);
    const jobId = await parsedJob();
    const res = await call('runPreview', previewInput(jobId), actors.alice.idToken);
    expect(res.body.result).toMatchObject({
      jobId,
      status: 'preview_ready',
      summary: { new: 1, updated: 1, unchanged: 0, problem: 1, rowsRead: 3, reportRows: 1 },
    });
    expect(await adminRead(`${A}/items/${itemId}`)).toEqual(before);
    let itemCount = 0;
    await asAdmin(env, async (db) => {
      itemCount = (await getDocs(collection(db, `${A}/items`))).size;
    });
    expect(itemCount).toBe(1);

    const aliceDb = env
      .authenticatedContext(actors.alice.uid, { email_verified: true })
      .firestore();
    const update = await getDoc(doc(aliceDb, `${A}/importJobs/${jobId}/rows/update_0001`));
    expect(update.get('rows')).toEqual([
      expect.objectContaining({
        rowNo: 3,
        itemId,
        baseVersion: 1,
        baseQuantity: 3,
        changes: [{ field: 'quantity', mode: 'set', from: 3, to: 5 }],
      }),
    ]);
    const bobDb = env.authenticatedContext(actors.bob.uid, { email_verified: true }).firestore();
    await expect(getDoc(doc(bobDb, `${A}/importJobs/${jobId}/rows/update_0001`))).rejects.toThrow();
  });

  it('the problem report comes back in the response, audited; no client reads the file', async () => {
    const jobId = await parsedJob();
    await call('runPreview', previewInput(jobId), actors.alice.idToken);
    const res = await call(
      'downloadImportReport',
      { companyId: COMPANY_A, jobId, requestId: crypto.randomUUID() },
      actors.alice.idToken,
    );
    const { fileName, csv } = res.body.result as { fileName: string; csv: string };
    expect(fileName).toMatch(/^import-problems-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(csv).toContain('Black ink');
    expect(csv).toContain('box');
    const reportPath = `importFiles/${COMPANY_A}/${jobId}/problems.csv`;
    const status = await fetch(
      `${STORAGE}/v0/b/${BUCKET}/o/${encodeURIComponent(reportPath)}?alt=media`,
      { headers: { Authorization: `Bearer ${actors.alice.idToken}` } },
    );
    expect(status.status).toBe(403);
    let actions: string[] = [];
    await asAdmin(env, async (db) => {
      actions = (await getDocs(collection(db, `${A}/auditLog`))).docs.map(
        (d) => d.get('action') as string,
      );
    });
    expect(actions).toContain('import.report_downloaded');
  });

  it('a read-only company still downloads the report (class read), and can’t preview', async () => {
    const jobId = await parsedJob();
    await call('runPreview', previewInput(jobId), actors.alice.idToken);
    await seedSubscription(env, COMPANY_A, {
      status: 'trial_expired',
      trialEndsAt: Timestamp.fromMillis(Date.now() - 1000),
    });
    const download = await call(
      'downloadImportReport',
      { companyId: COMPANY_A, jobId, requestId: crypto.randomUUID() },
      actors.alice.idToken,
    );
    expect(download.status).toBe(200);
    expect(codeOf(await call('runPreview', previewInput(jobId), actors.alice.idToken))).toBe(
      'ENTITLEMENT_READ_ONLY',
    );
  });

  it('no quantity mode: refused as invalid input; nothing has a default', async () => {
    const jobId = await parsedJob();
    const config: Record<string, unknown> = { ...CONFIG };
    delete config['quantityMode'];
    expect(
      codeOf(
        await call('runPreview', previewInput(jobId, COMPANY_A, config), actors.alice.idToken),
      ),
    ).toBe('INVALID_INPUT');
    expect((await job(jobId)).status).toBe('needs_mapping');
  });
});

describe('saved mappings (§5.3)', () => {
  const template = (name: string, requestId: string = crypto.randomUUID()) => ({
    companyId: COMPANY_A,
    requestId,
    name,
    mapping: { name: 0, sku: 1, quantity: 2, unit: 3 },
    headerSignature: 'h1-0123456789abcdef',
    matchKey: 'sku',
  });

  it('saved, listed by the manager through the rules, and deleted', async () => {
    const saved = await call(
      'saveImportTemplate',
      template('Supplier sheet'),
      actors.alice.idToken,
    );
    const { templateId } = saved.body.result as { templateId: string };
    const aliceDb = env
      .authenticatedContext(actors.alice.uid, { email_verified: true })
      .firestore();
    const listed = await getDocs(collection(aliceDb, `${A}/importTemplates`));
    expect(
      listed.docs.map((d): unknown[] => [d.id, d.get('name'), d.get('headerSignature')]),
    ).toEqual([[templateId, 'Supplier sheet', 'h1-0123456789abcdef']]);
    const deleted = await call(
      'deleteImportTemplate',
      { companyId: COMPANY_A, requestId: crypto.randomUUID(), templateId },
      actors.alice.idToken,
    );
    expect(deleted.body.result).toEqual({ deleted: true });
    expect((await getDocs(collection(aliceDb, `${A}/importTemplates`))).size).toBe(0);
  });

  it('20 at most, names unique ignoring case', async () => {
    for (let i = 0; i < 20; i += 1) {
      expect(
        (await call('saveImportTemplate', template(`Mapping ${String(i)}`), actors.alice.idToken))
          .status,
      ).toBe(200);
    }
    expect(
      codeOf(await call('saveImportTemplate', template('One more'), actors.alice.idToken)),
    ).toBe('TEMPLATE_LIMIT_REACHED');
    await call(
      'deleteImportTemplate',
      {
        companyId: COMPANY_A,
        requestId: crypto.randomUUID(),
        // Never "Mapping 3" itself: IDs are random, so the first one was it 1 time in 20.
        templateId: await templateIdNot('Mapping 3'),
      },
      actors.alice.idToken,
    );
    expect(
      codeOf(await call('saveImportTemplate', template('MAPPING 3'), actors.alice.idToken)),
    ).toBe('NAME_TAKEN');
  });

  it('two saves at once with the 20th place free: one is saved', async () => {
    for (let i = 0; i < 19; i += 1) {
      await call('saveImportTemplate', template(`Mapping ${String(i)}`), actors.alice.idToken);
    }
    const results = await Promise.all([
      call('saveImportTemplate', template('Last A'), actors.alice.idToken),
      call('saveImportTemplate', template('Last B'), actors.alice.idToken),
    ]);
    const codes = results.map((r) => (r.status === 200 ? 'ok' : codeOf(r))).sort();
    expect(codes).toEqual(['TEMPLATE_LIMIT_REACHED', 'ok']);
    expect(await templateIds()).toHaveLength(20);
  });
});

/** A saved mapping's ID whose name is not `name`. */
async function templateIdNot(name: string, cid = COMPANY_A): Promise<string> {
  let id = '';
  await asAdmin(env, async (db) => {
    const snap = await getDocs(collection(db, `companies/${cid}/importTemplates`));
    id = snap.docs.find((d) => d.data()['name'] !== name)?.id ?? '';
  });
  return id;
}

async function templateIds(cid = COMPANY_A): Promise<string[]> {
  let ids: string[] = [];
  await asAdmin(env, async (db) => {
    ids = (await getDocs(collection(db, `companies/${cid}/importTemplates`))).docs.map((d) => d.id);
  });
  return ids;
}

/** The standard battery (TEST_STRATEGY §5) for slice 4's callables. */
describe.each([
  'runPreview',
  'downloadImportReport',
  'saveImportTemplate',
  'deleteImportTemplate',
] as const)('%s: the battery', (name) => {
  /** A valid input on `cid`, and the state the call must leave alone when it is refused. */
  const ready = async (cid = COMPANY_A) => {
    const manager = cid === COMPANY_A ? actors.alice : actors.carol;
    if (name === 'runPreview' || name === 'downloadImportReport') {
      const jobId = await parsedJob(manager, cid);
      if (name === 'downloadImportReport') {
        await call('runPreview', previewInput(jobId, cid), manager.idToken);
        return { input: { companyId: cid, jobId, requestId: crypto.randomUUID() }, jobId };
      }
      return { input: previewInput(jobId, cid), jobId };
    }
    const save = {
      companyId: cid,
      requestId: crypto.randomUUID(),
      name: 'Supplier sheet',
      mapping: { name: 0, unit: 3 },
      headerSignature: 'h1-0123456789abcdef',
      matchKey: 'sku',
    };
    if (name === 'saveImportTemplate') return { input: save, jobId: undefined };
    const saved = await call('saveImportTemplate', save, manager.idToken);
    const { templateId } = saved.body.result as { templateId: string };
    return {
      input: { companyId: cid, requestId: crypto.randomUUID(), templateId },
      jobId: undefined,
    };
  };
  const state = async (cid = COMPANY_A, jobId?: string) =>
    JSON.stringify({
      job: jobId === undefined ? null : await adminRead(`companies/${cid}/importJobs/${jobId}`),
      templates: (await templateIds(cid)).sort(),
    });

  it('unauthenticated', async () => {
    const { input } = await ready();
    expect(codeOf(await call(name, input))).toBe('UNAUTHENTICATED');
  });

  it('not a member (Dave), a removed member (Eve), an employee (Bob): denied, nothing written', async () => {
    const { input, jobId } = await ready();
    const before = await state(COMPANY_A, jobId);
    for (const user of [actors.dave, actors.eve, actors.bob]) {
      expect(codeOf(await call(name, input, user.idToken))).toBe('PERMISSION_DENIED');
    }
    expect(await state(COMPANY_A, jobId)).toBe(before);
  });

  it('read-only, blocked and deactivated companies', async () => {
    const { input } = await ready();
    const readOnly = name === 'downloadImportReport' ? undefined : 'ENTITLEMENT_READ_ONLY';
    await seedSubscription(env, COMPANY_A, {
      status: 'trial_expired',
      trialEndsAt: Timestamp.fromMillis(Date.now() - 1000),
    });
    expect(codeOf(await call(name, input, actors.alice.idToken))).toBe(readOnly);
    await seedSubscription(env, COMPANY_A, { status: 'suspended' });
    expect(codeOf(await call(name, input, actors.alice.idToken))).toBe('ENTITLEMENT_BLOCKED');
    await seedSubscription(env, COMPANY_A);
    await asAdmin(env, (db) => updateDoc(doc(db, A), { status: 'deactivated' }));
    expect(
      codeOf(await call(name, { ...input, requestId: crypto.randomUUID() }, actors.alice.idToken)),
    ).toBe(readOnly);
  });

  it('invalid input: an unknown key, a missing one', async () => {
    const { input } = await ready();
    expect(codeOf(await call(name, { ...input, injected: true }, actors.alice.idToken))).toBe(
      'INVALID_INPUT',
    );
    const missing: Record<string, unknown> = { ...input };
    delete missing['requestId'];
    expect(codeOf(await call(name, missing, actors.alice.idToken))).toBe('INVALID_INPUT');
  });

  it("a member of B in A is denied; A's manager with B's job or template finds nothing in A", async () => {
    const { input } = await ready();
    expect(codeOf(await call(name, input, actors.carol.idToken))).toBe('PERMISSION_DENIED');
    if (name === 'saveImportTemplate') return;
    const inB = await ready(COMPANY_B);
    const bState = await state(COMPANY_B, inB.jobId);
    const crossed = {
      ...input,
      ...('jobId' in inB.input ? { jobId: inB.input.jobId } : {}),
      ...('templateId' in inB.input ? { templateId: inB.input.templateId } : {}),
    };
    const res = await call(name, crossed, actors.alice.idToken);
    if (name === 'deleteImportTemplate') expect(res.body.result).toEqual({ deleted: false });
    else expect(codeOf(res)).toBe('ENTRY_NOT_FOUND');
    expect(await state(COMPANY_B, inB.jobId)).toBe(bState);
  });

  it('a retry with the same requestId: the same answer', async () => {
    const { input } = await ready();
    const first = await call(name, input, actors.alice.idToken);
    const again = await call(name, input, actors.alice.idToken);
    expect(first.status).toBe(200);
    if (name === 'deleteImportTemplate') {
      // Deleted once; the retry finds nothing left to delete.
      expect(again.body.result).toEqual({ deleted: false });
    } else expect(again.body.result).toEqual(first.body.result);
    if (name === 'saveImportTemplate') expect(await templateIds()).toHaveLength(1);
  });

  it('rate limited where a limit applies; fails closed without it', async () => {
    const key =
      name === 'runPreview'
        ? 'runPreviewPerHourPerUser'
        : name === 'downloadImportReport'
          ? 'downloadImportReportPerHourPerUser'
          : undefined;
    if (key === undefined) return;
    const { input } = await ready();
    await seedConfig(env, { config: { rateLimits: { ...TEST_RATE_LIMITS, [key]: 1 } } });
    expect((await call(name, input, actors.alice.idToken)).status).toBe(200);
    expect(
      codeOf(await call(name, { ...input, requestId: crypto.randomUUID() }, actors.alice.idToken)),
    ).toBe('RATE_LIMITED');
    const rest = Object.fromEntries(
      Object.entries(TEST_RATE_LIMITS).filter(([limit]) => limit !== key),
    );
    await seedConfig(env, { config: { rateLimits: rest } });
    expect(
      codeOf(await call(name, { ...input, requestId: crypto.randomUUID() }, actors.alice.idToken)),
    ).toBe('INTERNAL');
  });
});

// --- Slice 5: the commit (D-153) ----------------------------------------------------------------

/** A job previewed from PREVIEW_BOOK: Cyan ink new, Magenta ink updated (when it exists). */
async function previewed(user: TestUser = actors.alice, cid = COMPANY_A): Promise<string> {
  const jobId = await parsedJob(user, cid);
  expect((await call('runPreview', previewInput(jobId, cid), user.idToken)).status).toBe(200);
  return jobId;
}
const jobInput = (jobId: string, cid = COMPANY_A) => ({
  companyId: cid,
  jobId,
  requestId: crypto.randomUUID(),
});

/** The job once its chain of tasks has stopped moving it (Cloud Tasks runs them). */
async function settled(jobId: string, cid = COMPANY_A): Promise<ImportJobDoc> {
  for (let i = 0; i < 120; i += 1) {
    const job = importJobDocSchema.parse(await adminRead(`companies/${cid}/importJobs/${jobId}`));
    if (job.status !== 'committing') return job;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('the commit never finished');
}

describe('commitImport over the wire, through Cloud Tasks (§7)', () => {
  it('a manager commits: the new item, the update and their movements; the lock freed, one event', async () => {
    const magenta = await magentaInk();
    const jobId = await previewed();
    const res = await call('commitImport', jobInput(jobId), actors.alice.idToken);
    expect(res.body.result).toMatchObject({ jobId, status: 'committing' });

    const job = await settled(jobId);
    // Black ink's row was a Problem at the preview (its unit), so not everything was imported.
    expect(job).toMatchObject({
      status: 'completed_with_errors',
      progress: { applied: 2, conflicts: 0, failed: 0 },
    });
    expect(await adminRead(`${A}/items/${magenta}`)).toMatchObject({ quantity: 5 });
    let cyan: Record<string, unknown> | undefined;
    await asAdmin(env, async (db) => {
      const items = await getDocs(collection(db, `${A}/items`));
      cyan = items.docs.map((d) => d.data()).find((item) => item['name'] === 'Cyan ink');
    });
    expect(cyan).toMatchObject({ sku: 'INK-CY', quantity: 4, createdBy: actors.alice.uid });
    expect(await adminRead(`${A}/stockMovements/imp_${jobId}_2`)).toMatchObject({
      source: { type: 'import', refId: jobId },
      usage: { used: 0, received: 0 },
    });
    expect(await adminRead(`${A}/meta/importLock`)).toBeUndefined();
    let events: string[] = [];
    await asAdmin(env, async (db) => {
      events = (await getDocs(collection(db, `${A}/events`))).docs.map(
        (d) => d.data()['type'] as string,
      );
    });
    expect(events).toEqual(['import.completed']);

    // The result on the job, for the result screen (D-159 §9); the final report's row count
    // follows once the report is written, just after the end.
    expect(job.result).toMatchObject({
      created: 1,
      updated: 1,
      changedMeanwhile: 0,
      notImported: 1,
      notApplied: [],
    });
    let reportRows: number | undefined;
    for (let i = 0; i < 40 && reportRows === undefined; i += 1) {
      const now = importJobDocSchema.parse(await adminRead(`${A}/importJobs/${jobId}`));
      reportRows = now.result?.reportRows;
      if (reportRows === undefined) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    expect(reportRows).toBe(1);
    const download = await call('downloadImportReport', jobInput(jobId), actors.alice.idToken);
    expect(download.status).toBe(200);
  });

  it('a manager reads the results on the row documents; an employee reads no job at all', async () => {
    const jobId = await previewed();
    await call('commitImport', jobInput(jobId), actors.alice.idToken);
    await settled(jobId);
    const aliceDb = env
      .authenticatedContext(actors.alice.uid, { email_verified: true })
      .firestore();
    const row = await getDoc(doc(aliceDb, `${A}/importJobs/${jobId}/rows/create_0001`));
    expect(row.data()?.['committed']).toBe(true);
    // No Magenta ink here: both rows are new, and both were applied.
    expect(row.get('rows')).toEqual([
      expect.objectContaining({ rowNo: 2, result: { status: 'applied' } }),
      expect.objectContaining({ rowNo: 3, result: { status: 'applied' } }),
    ]);
    const bobDb = env.authenticatedContext(actors.bob.uid, { email_verified: true }).firestore();
    await expect(getDoc(doc(bobDb, `${A}/importJobs/${jobId}/rows/create_0001`))).rejects.toThrow();
  });
});

/** The standard battery (TEST_STRATEGY §5) for slice 5's callables. */
// The owner's staging file (2026-11-06): new items only, in two units, one row with an unknown
// unit, under a mode other than `set`. A new item's write is always its starting stock, so the
// commit must accept it in every mode; before the fix every task failed (quantity_mode_mismatch).
const NEW_ITEMS_BOOK = xlsxFile({
  sheets: [
    {
      name: 'Inks',
      xml: sheetXml([
        ['Name', 'SKU', 'Unit', 'Qty', 'Unit cost'],
        ['Gloves', 'GLV-1', 'each', 40, 12.5],
        ['Primer', 'PRM-1', 'kg', 6, 8.99],
        ['Rags', 'RAG-1', 'pcs', 3, 1],
      ]),
    },
  ],
});

describe.each([
  ['add', 40, 6],
  ['ignore', 0, 0],
] as const)(
  'new items only, under %s (the owner’s staging file)',
  (quantityMode, gloves, primer) => {
    it('both are created at their starting stock; the unknown unit is not imported', async () => {
      const jobId = await parsedJob(actors.alice, COMPANY_A, NEW_ITEMS_BOOK);
      const config = {
        ...CONFIG,
        mapping: { name: 0, sku: 1, unit: 2, quantity: 3, unitCost: 4 },
        quantityMode,
      };
      const preview = await call(
        'runPreview',
        previewInput(jobId, COMPANY_A, config),
        actors.alice.idToken,
      );
      expect(preview.status).toBe(200);
      expect(await adminRead(`${A}/importJobs/${jobId}`)).toMatchObject({
        summary: { new: 2, problem: 1 },
      });
      expect((await call('commitImport', jobInput(jobId), actors.alice.idToken)).status).toBe(200);

      const job = await settled(jobId);
      expect(job).toMatchObject({
        status: 'completed_with_errors',
        progress: { applied: 2, conflicts: 0, failed: 0 },
      });
      let made: Array<Record<string, unknown>> = [];
      await asAdmin(env, async (db) => {
        made = (await getDocs(collection(db, `${A}/items`))).docs.map((d) => d.data());
      });
      expect(made).toHaveLength(2);
      expect(made).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Gloves', unit: 'each', quantity: gloves }),
          expect.objectContaining({ name: 'Primer', unit: 'kg', quantity: primer }),
        ]),
      );
      expect(await adminRead(`${A}/stockMovements/imp_${jobId}_2`)).toMatchObject({
        previousQuantity: 0,
        newQuantity: gloves,
        mode: 'set',
      });
    });
  },
);

describe.each(['commitImport', 'resumeImport'] as const)('%s: the battery', (name) => {
  /** A valid input on `cid`: a previewed job, or for resume one paused mid-commit. */
  const ready = async (cid = COMPANY_A) => {
    const manager = cid === COMPANY_A ? actors.alice : actors.carol;
    const jobId = await previewed(manager, cid);
    if (name === 'resumeImport') {
      await asAdmin(env, (db) =>
        updateDoc(doc(db, `companies/${cid}/importJobs/${jobId}`), {
          status: 'paused',
          committedBy: manager.uid,
          committedByName: 'A manager',
          commitRequestId: crypto.randomUUID(),
          commitRound: 0,
          committedAt: Timestamp.now(),
          progressAt: Timestamp.now(),
          pausedAt: Timestamp.now(),
          progress: {
            nextDoc: 0,
            docsTotal: 1,
            references: 0,
            applied: 0,
            skipped: 0,
            conflicts: 0,
            failed: 0,
            pausedReason: 'read_only',
          },
        }),
      );
    }
    return { input: jobInput(jobId, cid), jobId };
  };
  const state = async (cid: string, jobId: string) =>
    JSON.stringify(await adminRead(`companies/${cid}/importJobs/${jobId}`));

  it('unauthenticated', async () => {
    const { input } = await ready();
    expect(codeOf(await call(name, input))).toBe('UNAUTHENTICATED');
  });

  it('not a member (Dave), a removed member (Eve), an employee (Bob): denied, nothing written', async () => {
    const { input, jobId } = await ready();
    const before = await state(COMPANY_A, jobId);
    for (const user of [actors.dave, actors.eve, actors.bob]) {
      expect(codeOf(await call(name, input, user.idToken))).toBe('PERMISSION_DENIED');
    }
    expect(await state(COMPANY_A, jobId)).toBe(before);
  });

  it('read-only, blocked and deactivated companies', async () => {
    const { input, jobId } = await ready();
    const before = await state(COMPANY_A, jobId);
    await seedSubscription(env, COMPANY_A, {
      status: 'trial_expired',
      trialEndsAt: Timestamp.fromMillis(Date.now() - 1000),
    });
    expect(codeOf(await call(name, input, actors.alice.idToken))).toBe('ENTITLEMENT_READ_ONLY');
    await seedSubscription(env, COMPANY_A, { status: 'suspended' });
    expect(codeOf(await call(name, input, actors.alice.idToken))).toBe('ENTITLEMENT_BLOCKED');
    await seedSubscription(env, COMPANY_A);
    await asAdmin(env, (db) => updateDoc(doc(db, A), { status: 'deactivated' }));
    expect(codeOf(await call(name, jobInput(jobId), actors.alice.idToken))).toBe(
      'ENTITLEMENT_READ_ONLY',
    );
    expect(await state(COMPANY_A, jobId)).toBe(before);
  });

  it('invalid input: an unknown key, a missing one', async () => {
    const { input } = await ready();
    expect(codeOf(await call(name, { ...input, quantityMode: 'set' }, actors.alice.idToken))).toBe(
      'INVALID_INPUT',
    );
    const missing: Record<string, unknown> = { ...input };
    delete missing['requestId'];
    expect(codeOf(await call(name, missing, actors.alice.idToken))).toBe('INVALID_INPUT');
  });

  it("a member of B in A is denied; A's manager with B's job finds nothing in A", async () => {
    const { input } = await ready();
    expect(codeOf(await call(name, input, actors.carol.idToken))).toBe('PERMISSION_DENIED');
    const inB = await ready(COMPANY_B);
    const bState = await state(COMPANY_B, inB.jobId);
    const res = await call(name, { ...input, jobId: inB.jobId }, actors.alice.idToken);
    expect(codeOf(res)).toBe('ENTRY_NOT_FOUND');
    expect(await state(COMPANY_B, inB.jobId)).toBe(bState);
  });

  it('a second call: the state, nothing started twice', async () => {
    const { input, jobId } = await ready();
    expect((await call(name, input, actors.alice.idToken)).status).toBe(200);
    const again = await call(name, jobInput(jobId), actors.alice.idToken);
    if (name === 'commitImport') expect(again.status).toBe(200);
    else expect(codeOf(again)).toBe('IMPORT_NOT_READY');
    await settled(jobId);
    let started = 0;
    await asAdmin(env, async (db) => {
      started = (await getDocs(collection(db, `${A}/auditLog`))).docs.filter(
        (d) => d.data()['action'] === 'import.started',
      ).length;
    });
    expect(started).toBe(name === 'commitImport' ? 1 : 0);
  });

  it('rate limited (commitImportPerHourPerUser, shared); fails closed without it', async () => {
    const { input, jobId } = await ready();
    const before = await state(COMPANY_A, jobId);
    await seedConfig(env, {
      config: { rateLimits: { ...TEST_RATE_LIMITS, commitImportPerHourPerUser: 1 } },
    });
    // This hour's one call is used up (one import at a time, so not by another job's commit).
    const { windowMs } = RATE_LIMITS.commitImportPerHourPerUser;
    const index = windowIndex(Date.now(), windowMs);
    const subject = `u:${actors.alice.uid}`;
    await asAdmin(env, (db) =>
      setDoc(doc(db, `rateLimits/commitImportPerHourPerUser:${subject}:${String(index)}`), {
        limit: 'commitImportPerHourPerUser',
        subject,
        windowStart: Timestamp.fromMillis(index * windowMs),
        count: 1,
        expiresAt: Timestamp.fromMillis((index + 1) * windowMs + 86_400_000),
      }),
    );
    expect(codeOf(await call(name, input, actors.alice.idToken))).toBe('RATE_LIMITED');
    const rest = Object.fromEntries(
      Object.entries(TEST_RATE_LIMITS).filter(([limit]) => limit !== 'commitImportPerHourPerUser'),
    );
    await seedConfig(env, { config: { rateLimits: rest } });
    expect(codeOf(await call(name, jobInput(jobId), actors.alice.idToken))).toBe('INTERNAL');
    expect(await state(COMPANY_A, jobId)).toBe(before);
  });
});
