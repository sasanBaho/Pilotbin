import { PHOTO_CONTENT_TYPE } from '@pilotbin/shared';

import { storageBucket } from '../../../core/admin';

/**
 * The photo files in Storage (D-094). Paths come only from the shared path helpers, with the
 * verified company ID; nothing here takes a path from a request.
 */
export interface PhotoFiles {
  /** The file's bytes, or null if there is none. */
  read(path: string): Promise<Uint8Array | null>;
  /** Writes a checked JPEG with its own download token (a new token per file, never reused). */
  save(path: string, bytes: Uint8Array, token: string): Promise<void>;
  /** Deletes the files; a missing one is not an error. */
  remove(paths: readonly string[]): Promise<void>;
  /** The download URL for a file and its token. */
  url(path: string, token: string): string;
}

const notFound = (error: unknown) => (error as { code?: unknown } | null)?.code === 404;

export const storagePhotoFiles: PhotoFiles = {
  async read(path) {
    try {
      const [contents] = await storageBucket().file(path).download();
      return new Uint8Array(contents);
    } catch (error) {
      if (notFound(error)) return null;
      throw error;
    }
  },
  async save(path, bytes, token) {
    await storageBucket()
      .file(path)
      .save(Buffer.from(bytes), {
        resumable: false,
        contentType: PHOTO_CONTENT_TYPE,
        metadata: {
          // Each upload has its own folder, so a file never changes once written.
          cacheControl: 'private, max-age=31536000, immutable',
          metadata: { firebaseStorageDownloadTokens: token },
        },
      });
  },
  async remove(paths) {
    await Promise.all(
      paths.map(async (path) => {
        try {
          await storageBucket().file(path).delete();
        } catch (error) {
          if (!notFound(error)) throw error;
        }
      }),
    );
  },
  url(path, token) {
    const emulator = process.env['FIREBASE_STORAGE_EMULATOR_HOST'];
    const host =
      emulator === undefined || emulator === ''
        ? 'https://firebasestorage.googleapis.com'
        : `http://${emulator.replace(/^https?:\/\//, '')}`;
    return `${host}/v0/b/${storageBucket().name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
  },
};
