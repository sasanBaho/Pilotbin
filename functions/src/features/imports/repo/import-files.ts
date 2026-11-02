import { storageBucket } from '../../../core/admin';

/**
 * An import's files in Storage (D-133 §4, D-143): the uploaded source and, from slice 4, the problem
 * report. Paths come only from the shared path helpers with the verified company ID and the job's
 * derived ID; nothing here takes a path from a request.
 */
export interface ImportFiles {
  /** The file's size in bytes, or null if there is none. */
  size(path: string): Promise<number | null>;
  /** The file's bytes, or null if there is none. */
  read(path: string): Promise<Buffer | null>;
  /** Writes a text file the server made (the problem report), private, never cached. */
  save(path: string, text: string, contentType: string): Promise<void>;
  /** Deletes the files; a missing one is not an error. */
  remove(paths: readonly string[]): Promise<void>;
}

const notFound = (error: unknown) => (error as { code?: unknown } | null)?.code === 404;

export const storageImportFiles: ImportFiles = {
  async size(path) {
    try {
      const [metadata] = await storageBucket().file(path).getMetadata();
      return Number(metadata.size ?? 0);
    } catch (error) {
      if (notFound(error)) return null;
      throw error;
    }
  },
  async read(path) {
    try {
      const [contents] = await storageBucket().file(path).download();
      return contents;
    } catch (error) {
      if (notFound(error)) return null;
      throw error;
    }
  },
  async save(path, text, contentType) {
    await storageBucket()
      .file(path)
      .save(Buffer.from(text, 'utf8'), {
        resumable: false,
        contentType,
        metadata: { cacheControl: 'private, no-store' },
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
};
