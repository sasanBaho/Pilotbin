import type { AttachItemPhotoResult, CompanyId } from '@pilotbin/shared';
import { ref, uploadBytesResumable } from 'firebase/storage';

import { getStorageClient } from '../../../lib/firebase/client';
import { attachItemPhoto, createUploadIntent } from '../api/items-client';
import type { EncodedPhoto } from './encode-photo';

/**
 * Sends an encoded photo (D-094): an upload intent from the server, the two files to its staging
 * folder (Storage rules check them), then attach, which checks and strips them and sets the
 * item's photo. Each call is one new upload; the caller keeps a second tap from starting another.
 */
export type UploadStage = { stage: 'uploading'; percent: number } | { stage: 'saving' };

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

export async function uploadItemPhoto(
  companyId: CompanyId,
  itemId: string,
  encoded: EncodedPhoto,
  onStage: (stage: UploadStage) => void = () => undefined,
): Promise<AttachItemPhotoResult> {
  onStage({ stage: 'uploading', percent: 0 });
  const intent = await createUploadIntent(companyId, itemId, crypto.randomUUID());
  const total = encoded.photo.size + encoded.thumb.size;
  const sent = { photo: 0, thumb: 0 };
  const report = () => {
    onStage({
      stage: 'uploading',
      percent: Math.min(100, Math.round(((sent.photo + sent.thumb) / total) * 100)),
    });
  };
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
  onStage({ stage: 'saving' });
  return attachItemPhoto(companyId, intent.intentId, crypto.randomUUID());
}
