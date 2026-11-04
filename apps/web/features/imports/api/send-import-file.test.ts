import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  create: vi.fn(),
  parse: vi.fn(),
  refused: new Set<string>(),
  uploads: [] as Array<{ path: string; contentType: string | undefined }>,
}));
vi.mock('./imports-client', () => ({ createImportJob: state.create, startParse: state.parse }));
vi.mock('../../../lib/firebase/client', () => ({ getStorageClient: () => ({}) }));
vi.mock('firebase/storage', () => ({
  ref: (_s: unknown, path: string) => path,
  uploadBytesResumable: (path: string, _blob: Blob, meta?: { contentType?: string }) => ({
    on: (
      _e: string,
      next: (s: { bytesTransferred: number }) => void,
      fail: () => void,
      done: () => void,
    ) => {
      state.uploads.push({ path, contentType: meta?.contentType });
      next({ bytesTransferred: 1 });
      if (state.refused.has(path)) fail();
      else done();
    },
  }),
}));

import { ImportUploadFailed, newImportSession, sendImportFile } from './send-import-file';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const JOB = 'JobJobJobJobJobJob01';
const NOW = 1_800_000_000_000;
const PATH = `importFiles/${C}/${JOB}/source`;
const CSV = 'text/csv';
const file = new File(['a,b\n1,2'], 'stock.csv', { type: 'text/csv' });
const created = (status = 'uploaded', expiresAt = NOW + 600_000) => ({
  jobId: JOB,
  status,
  upload: { path: PATH, maxBytes: 5_242_880, contentType: CSV, expiresAt },
});
const send = (session = newImportSession(), onJob = vi.fn()) =>
  sendImportFile(C, file, 'csv', session, { onJob, onPercent: () => undefined }, () => NOW);

beforeEach(() => {
  state.create.mockReset();
  state.parse.mockReset();
  state.refused.clear();
  state.uploads.length = 0;
  state.parse.mockResolvedValue({ jobId: JOB, status: 'needs_mapping' });
});

describe('sending a chosen file (D-159 §5.1): job, upload, read', () => {
  it('a first try: the job, the upload with the job’s content type, then the read', async () => {
    state.create.mockResolvedValue(created());
    const onJob = vi.fn();
    const session = newImportSession();
    await expect(send(session, onJob)).resolves.toEqual({ jobId: JOB, status: 'needs_mapping' });
    expect(onJob).toHaveBeenCalledWith(JOB);
    expect(state.create).toHaveBeenCalledWith(C, session.createRequestId, file, 'csv');
    expect(state.uploads).toEqual([{ path: PATH, contentType: CSV }]);
    expect(state.parse).toHaveBeenCalledWith(C, JOB, session.parseRequestId);
  });

  it('a retry uses the same request IDs, so the same job', async () => {
    state.create.mockResolvedValue(created());
    state.parse.mockRejectedValueOnce(new Error('internal [500]'));
    const session = newImportSession();
    await expect(send(session)).rejects.toThrow();
    const first = { ...session };
    await send(session);
    expect(state.create.mock.calls.map((c: unknown[]) => c[1])).toEqual([
      first.createRequestId,
      first.createRequestId,
    ]);
    expect(state.parse.mock.calls.map((c: unknown[]) => c[2])).toEqual([
      first.parseRequestId,
      first.parseRequestId,
    ]);
  });

  it('a retry whose upload Storage refuses (the intent used up) goes on to the read', async () => {
    state.create.mockResolvedValue(created());
    const session = newImportSession();
    state.parse.mockRejectedValueOnce(new Error('internal [500]'));
    await expect(send(session)).rejects.toThrow();
    state.refused.add(PATH);
    await expect(send(session)).resolves.toMatchObject({ status: 'needs_mapping' });
  });

  it('a first upload Storage refuses is an upload failure', async () => {
    state.create.mockResolvedValue(created());
    state.refused.add(PATH);
    await expect(send()).rejects.toThrow(ImportUploadFailed);
    expect(state.parse).not.toHaveBeenCalled();
  });

  it('a job already past the upload (an earlier try) is not uploaded again', async () => {
    state.create.mockResolvedValue(created('parsing'));
    await send();
    expect(state.uploads).toEqual([]);
    expect(state.parse).toHaveBeenCalledTimes(1);
  });

  it('an upload time already over goes straight to the read, which says so', async () => {
    state.create.mockResolvedValue(created('uploaded', NOW - 1));
    await send();
    expect(state.uploads).toEqual([]);
    expect(state.parse).toHaveBeenCalledTimes(1);
  });
});
