import { IMPORT_ROW_DOC_PREFIX, type ImportRowsDoc } from '@pilotbin/shared';

import { db } from '../../../core/admin';
import type { CompanyContext } from '../../../core/company-context';
import { companyCollection } from '../../../core/repo';

/** A preview's row documents (D-133 §6, D-144), under `importJobs/{jobId}/rows`. */
export interface RowDocStore {
  /** Writes these, and deletes the outcome documents of an earlier preview not among them. */
  replace(
    context: CompanyContext,
    jobId: string,
    docs: ReadonlyArray<{ id: string; data: ImportRowsDoc }>,
  ): Promise<void>;
}

export const firestoreRowDocs: RowDocStore = {
  async replace(context, jobId, docs) {
    const rows = companyCollection(context, 'importJobs').doc(jobId).collection('rows');
    const keep = new Set(docs.map((doc) => doc.id));
    const prefixes = Object.values(IMPORT_ROW_DOC_PREFIX);
    // Only the outcome documents; the sheet previews stay. IDs only (an empty field mask).
    const earlier = (await rows.select().get()).docs
      .map((doc) => doc.id)
      .filter((id) => prefixes.some((prefix) => id.startsWith(`${prefix}_`)) && !keep.has(id));
    const writer = db().bulkWriter();
    for (const id of earlier) void writer.delete(rows.doc(id));
    for (const doc of docs) void writer.set(rows.doc(doc.id), doc.data);
    await writer.close();
  },
};
