import type { AttachItemPhotoResult, CompanyId } from '@pilotbin/shared';
import { ref, uploadBytesResumable } from 'firebase/storage';

import { callableErrorCode } from '../../../lib/errors/callable-error';
import { getStorageClient } from '../../../lib/firebase/client';
import { newRequestId } from '../../../lib/ids';
import { attachItemPhoto, createUploadIntent } from '../api/items-client';
import type { EncodedPhoto } from './encode-photo';

/**
 * Sends an encoded photo (D-094): an upload intent from the server, the two files to its staging
 * folder (Storage rules check them), then attach, which checks and strips them and sets the
 * item's photo.
 *
 * One **session** per chosen photo, kept by the caller and passed again on every retry (owner,
 * D-094: a retry never creates a second photo). The same session asks for the same intent (the
 * server derives it from the request ID), and attaching an intent twice changes nothing. So if
 * an attach went through but its reply was lost, the retry finds that photo instead of adding
 * another:
 * - if Storage refuses the files on a retry (the intent is used), the same attach reports the
 *   photo it already made;
 * - if the intent's upload time has passed, attach first: "already attached" ends here, and only
 *   an intent that never became a photo (expired or invalid) is replaced by a new session.
 */
export type UploadStage = { stage: 'uploading'; percent: number } | { stage: 'saving' };

export interface UploadSession {
  intentRequestId: string;
  attachRequestId: string;
  /** Tries so far with these request IDs. */
  attempts: number;
}

export const newUploadSession = (): UploadSession => ({
  intentRequestId: newRequestId(),
  attachRequestId: newRequestId(),
  attempts: 0,
});

/** The files didn't reach Storage (network, a refused upload, or it took too long). */
export class PhotoUploadFailed extends Error {
  override readonly name = 'PhotoUploadFailed';
}

function put(path: string, blob: Blob, onBytes: (sent: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const task = uploadBytesResumable(ref(getStorageClient(), path), blob, {
      contentType: 'image/jpeg',
    });
    task.on(
      'state_changed',
      (snapshot) => {
        onBytes(snapshot.bytesTransferred);
      },
      () => {
        reject(new PhotoUploadFailed());
      },
      () => {
        resolve();
      },
    );
  });
}

const NEVER_ATTACHED = ['UPLOAD_EXPIRED', 'PHOTO_INVALID'];

export async function uploadItemPhoto(
  companyId: CompanyId,
  itemId: string,
  encoded: EncodedPhoto,
  session: UploadSession,
  onStage: (stage: UploadStage) => void = () => undefined,
  now: () => number = Date.now,
  /** Set on the one renewal a send may make, so an expired intent can't loop. */
  renewed = false,
): Promise<AttachItemPhotoResult> {
  session.attempts += 1;
  const retry = session.attempts > 1;
  onStage({ stage: 'uploading', percent: 0 });
  const intent = await createUploadIntent(companyId, itemId, session.intentRequestId);
  const attach = () => {
    onStage({ stage: 'saving' });
    return attachItemPhoto(companyId, intent.intentId, session.attachRequestId);
  };

  if (now() >= intent.expiresAt) {
    // Too late to upload to this intent; a try before may have attached it.
    try {
      return await attach();
    } catch (error) {
      if (!NEVER_ATTACHED.includes(callableErrorCode(error) ?? '')) throw error;
      // A brand-new intent can't have expired already: something is off; say "try again".
      if (renewed) throw new PhotoUploadFailed();
      // It never became a photo: a new upload for the same chosen picture.
      Object.assign(session, newUploadSession());
      return uploadItemPhoto(companyId, itemId, encoded, session, onStage, now, true);
    }
  }

  const total = encoded.photo.size + encoded.thumb.size;
  const sent = { photo: 0, thumb: 0 };
  const report = () => {
    onStage({
      stage: 'uploading',
      percent: Math.min(100, Math.round(((sent.photo + sent.thumb) / total) * 100)),
    });
  };
  try {
    await Promise.all([
      put(intent.photoPath, encoded.photo, (bytes) => {
        sent.photo = bytes;
        report();
      }),
      put(intent.thumbPath, encoded.thumb, (bytes) => {
        sent.thumb = bytes;
        report();
      }),
    ]);
  } catch (error) {
    if (!retry || !(error instanceof PhotoUploadFailed)) throw error;
    // Storage refuses uploads to a used intent: an earlier try's attach may have gone through.
    try {
      return await attach();
    } catch {
      throw error;
    }
  }
  return attach();
}
