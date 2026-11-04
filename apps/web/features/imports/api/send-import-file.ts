import type { CompanyId, ImportFileKind, ImportJobState } from '@pilotbin/shared';
import { ref, uploadBytesResumable } from 'firebase/storage';

import { getStorageClient } from '../../../lib/firebase/client';
import { newRequestId } from '../../../lib/ids';
import { createImportJob, startParse } from './imports-client';

/**
 * One chosen file's requests (D-159 §5.1), kept by the File step and passed again on every retry:
 * the same `createImportJob` request returns the same job (D-143), and the same `startParse`
 * request reads it once. A new file gets a new session.
 */
export interface ImportSession {
  createRequestId: string;
  parseRequestId: string;
  attempts: number;
}

export const newImportSession = (): ImportSession => ({
  createRequestId: newRequestId(),
  parseRequestId: newRequestId(),
  attempts: 0,
});

/** The file didn't reach Storage (network, a refused upload, or it took too long). */
export class ImportUploadFailed extends Error {
  override readonly name = 'ImportUploadFailed';
}

function put(path: string, file: File, contentType: string, onBytes: (sent: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const task = uploadBytesResumable(ref(getStorageClient(), path), file, { contentType });
    task.on(
      'state_changed',
      (snapshot) => {
        onBytes(snapshot.bytesTransferred);
      },
      () => {
        reject(new ImportUploadFailed());
      },
      () => {
        resolve();
      },
    );
  });
}

/**
 * The job, the upload to its path with its content type (the Storage rule checks both), then the
 * read on the server. `onJob` gets the job's ID as soon as it exists, so the page's URL can hold
 * it. Past the upload time, or on a retry Storage refuses (the intent is used up by an earlier
 * try's read), it goes on to `startParse`, which answers with where the job really is.
 */
export async function sendImportFile(
  companyId: CompanyId,
  file: File,
  kind: ImportFileKind,
  session: ImportSession,
  on: { onJob: (jobId: string) => void; onPercent: (percent: number) => void },
  now: () => number = Date.now,
): Promise<ImportJobState> {
  session.attempts += 1;
  const retry = session.attempts > 1;
  const job = await createImportJob(companyId, session.createRequestId, file, kind);
  on.onJob(job.jobId);
  if (job.status === 'uploaded' && now() < job.upload.expiresAt) {
    on.onPercent(0);
    try {
      await put(job.upload.path, file, job.upload.contentType, (sent) => {
        on.onPercent(Math.min(100, Math.round((sent / Math.max(file.size, 1)) * 100)));
      });
    } catch (error) {
      if (!retry || !(error instanceof ImportUploadFailed)) throw error;
    }
  }
  return startParse(companyId, job.jobId, session.parseRequestId);
}
