import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  createIntent: vi.fn(),
  attach: vi.fn(),
  /** Paths the fake Storage refuses (an upload to a used or expired intent). */
  refused: new Set<string>(),
  uploads: [] as string[],
}));
vi.mock('../api/items-client', () => ({
  createUploadIntent: state.createIntent,
  attachItemPhoto: state.attach,
}));
vi.mock('../../../lib/firebase/client', () => ({ getStorageClient: () => ({}) }));
vi.mock('firebase/storage', () => ({
  ref: (_s: unknown, path: string) => path,
  uploadBytesResumable: (path: string) => ({
    on: (_e: string, _next: unknown, fail: () => void, done: () => void) => {
      state.uploads.push(path);
      if (state.refused.has(path)) fail();
      else done();
    },
  }),
}));

import { newUploadSession, PhotoUploadFailed, uploadItemPhoto } from './upload-photo';

/**
 * Retries (owner, D-094): the same session reuses the same intent, and never makes a second
 * photo, including when an earlier attach went through and only its reply was lost.
 */
const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ITEM = 'itemAAAAAAAAAAAAAAA1';
const NOW = 1_800_000_000_000;
const encoded = { photo: new Blob(['p']), thumb: new Blob(['t']), width: 64, height: 48 };
const PHOTO = { url: 'u', thumbUrl: 't', width: 64, height: 48 };
const intentFor = (requestId: string, expiresAt = NOW + 600_000) => ({
  intentId: `intent${requestId.slice(0, 14).replace(/-/g, 'x')}`,
  photoPath: `staging/${C}/${requestId}/photo.jpg`,
  thumbPath: `staging/${C}/${requestId}/thumb.jpg`,
  maxBytes: 2097152,
  contentType: 'image/jpeg',
  expiresAt,
});
const code = (c: string) => new Error(`${c} [400]`);
const send = (session = newUploadSession(), now = NOW) =>
  uploadItemPhoto(
    C,
    ITEM,
    encoded,
    session,
    () => undefined,
    () => now,
  );

beforeEach(() => {
  state.createIntent.mockReset();
  state.attach.mockReset();
  state.refused.clear();
  state.uploads.length = 0;
  state.createIntent.mockImplementation((_c: string, _i: string, requestId: string) =>
    Promise.resolve(intentFor(requestId)),
  );
});

describe('one session per chosen photo', () => {
  it('a first try: intent, both files, attach', async () => {
    state.attach.mockResolvedValue({ applied: true, replaced: false, photo: PHOTO });
    const session = newUploadSession();
    await send(session);
    expect(state.createIntent).toHaveBeenCalledWith(C, ITEM, session.intentRequestId);
    expect(state.uploads).toHaveLength(2);
    expect(state.attach).toHaveBeenCalledWith(C, expect.any(String), session.attachRequestId);
  });

  it('a retry after a failed upload asks for the same intent and attaches it with the same request', async () => {
    const session = newUploadSession();
    const first = intentFor(session.intentRequestId);
    state.refused.add(first.thumbPath);
    await expect(send(session)).rejects.toBeInstanceOf(PhotoUploadFailed);
    expect(state.attach).not.toHaveBeenCalled(); // a first try's upload failure is just a failure
    state.refused.clear();
    state.attach.mockResolvedValue({ applied: true, replaced: false, photo: PHOTO });
    await send(session);
    expect(state.createIntent.mock.calls.map((c) => c[2] as string)).toEqual([
      session.intentRequestId,
      session.intentRequestId,
    ]);
    expect(state.attach).toHaveBeenCalledTimes(1);
  });

  it('the reply to an attach was lost: the retry finds that photo, makes no second one', async () => {
    const session = newUploadSession();
    // First try: uploaded and attached, but the reply never arrived.
    state.attach.mockRejectedValueOnce(new Error('network'));
    await expect(send(session)).rejects.toThrow('network');
    // Retry: Storage refuses the used intent's files; the same attach reports the photo.
    const intent = intentFor(session.intentRequestId);
    state.refused.add(intent.photoPath);
    state.refused.add(intent.thumbPath);
    state.attach.mockResolvedValueOnce({ applied: false, replaced: false, photo: PHOTO });
    expect(await send(session)).toEqual({ applied: false, replaced: false, photo: PHOTO });
    expect(state.createIntent).toHaveBeenCalledTimes(2);
    expect(new Set(state.createIntent.mock.calls.map((c) => c[2] as string)).size).toBe(1);
  });

  it('after the intent expired: attach first; already attached is the answer', async () => {
    const session = newUploadSession();
    const old = session.intentRequestId;
    // Only the session's own intent has expired; a new one would be fresh.
    state.createIntent.mockImplementation((_c: string, _i: string, requestId: string) =>
      Promise.resolve(intentFor(requestId, requestId === old ? NOW - 1 : NOW + 600_000)),
    );
    state.attach.mockResolvedValue({ applied: false, replaced: false, photo: PHOTO });
    expect(await send(session)).toMatchObject({ applied: false });
    expect(state.uploads).toEqual([]);
    expect(state.createIntent).toHaveBeenCalledTimes(1);
  });

  it('after the intent expired and it never became a photo: one new session, then the upload', async () => {
    const session = newUploadSession();
    const old = session.intentRequestId;
    state.createIntent.mockImplementation((_c: string, _i: string, requestId: string) =>
      Promise.resolve(intentFor(requestId, requestId === old ? NOW - 1 : NOW + 600_000)),
    );
    state.attach
      .mockRejectedValueOnce(code('UPLOAD_EXPIRED'))
      .mockResolvedValueOnce({ applied: true, replaced: false, photo: PHOTO });
    expect(await send(session)).toMatchObject({ applied: true });
    expect(session.intentRequestId).not.toBe(old);
    expect(state.createIntent.mock.calls.map((c) => c[2] as string)).toEqual([
      old,
      session.intentRequestId,
    ]);
    expect(state.uploads).toHaveLength(2);
  });

  it('any other refusal after expiry is passed on, without a new session', async () => {
    const session = newUploadSession();
    const old = session.intentRequestId;
    state.createIntent.mockImplementation((_c: string, _i: string, requestId: string) =>
      Promise.resolve(intentFor(requestId, requestId === old ? NOW - 1 : NOW + 600_000)),
    );
    state.attach.mockRejectedValue(code('ITEM_ARCHIVED'));
    await expect(send(session)).rejects.toThrow('ITEM_ARCHIVED');
    expect(session.intentRequestId).toBe(old);
    expect(state.createIntent).toHaveBeenCalledTimes(1);
  });

  it('a new intent that is somehow already expired is not renewed again: no loop', async () => {
    let calls = 0;
    state.createIntent.mockImplementation((_c: string, _i: string, requestId: string) => {
      calls += 1;
      // A loop would come back for a third intent: refuse it, so the test fails, not hangs.
      if (calls > 2) return Promise.reject(new Error('looped'));
      return Promise.resolve(intentFor(requestId, NOW - 1));
    });
    state.attach.mockRejectedValue(code('UPLOAD_EXPIRED'));
    await expect(send()).rejects.toBeInstanceOf(PhotoUploadFailed);
    expect(state.createIntent).toHaveBeenCalledTimes(2);
  });
});
