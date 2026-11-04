import {
  importJobDocSchema,
  importRowDocId,
  importRowsDocSchema,
  importSheetDocId,
  importSheetPreviewDocSchema,
  importTemplateDocSchema,
  IMPORT_MAX_TEMPLATES,
  type CompanyId,
  type ImportJobDoc,
  type ImportRowOutcome,
  type ImportRowsDoc,
  type ImportSheetPreviewDoc,
  type ImportTemplateDoc,
} from '@pilotbin/shared';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';

/**
 * The import screens' one-time reads (D-159 §11), all managers-only by the rules (D-143):
 * - Past imports: `importJobs` newest first, 25 a page (the rules suite runs this query);
 * - a sheet's first rows, `rows/sheet_{nnnn}`: one read;
 * - one page of an outcome, `rows/{create|update|unchanged|problem}_{nnnn}`: one read for 50 rows,
 *   by its fixed ID, so no query and no index;
 * - the saved mappings: at most 20, read once.
 * A document that fails its schema is skipped (a page) or missing (a single read).
 */
export const PAST_IMPORTS_PAGE_SIZE = 25;

const jobs = (db: Firestore, companyId: CompanyId) =>
  collection(db, 'companies', companyId, 'importJobs');
const rowDoc = (db: Firestore, companyId: CompanyId, jobId: string, docId: string) =>
  doc(db, 'companies', companyId, 'importJobs', jobId, 'rows', docId);

export interface ListedImport {
  id: string;
  job: ImportJobDoc;
}

export async function fetchPastImports(
  db: Firestore,
  companyId: CompanyId,
  after: QueryDocumentSnapshot | null,
): Promise<{ entries: ListedImport[]; cursor: QueryDocumentSnapshot | null }> {
  const snapshot = await getDocs(
    query(
      jobs(db, companyId),
      orderBy('createdAt', 'desc'),
      ...(after === null ? [] : [startAfter(after)]),
      limit(PAST_IMPORTS_PAGE_SIZE),
    ),
  );
  const entries = snapshot.docs.flatMap((d) => {
    const parsed = importJobDocSchema.safeParse(d.data());
    return parsed.success ? [{ id: d.id, job: parsed.data }] : [];
  });
  const last = snapshot.docs.at(-1);
  return {
    entries,
    cursor: snapshot.docs.length === PAST_IMPORTS_PAGE_SIZE && last !== undefined ? last : null,
  };
}

export async function fetchSheetPreview(
  db: Firestore,
  companyId: CompanyId,
  jobId: string,
  sheetIndex: number,
): Promise<ImportSheetPreviewDoc | null> {
  const snapshot = await getDoc(rowDoc(db, companyId, jobId, importSheetDocId(sheetIndex)));
  const parsed = importSheetPreviewDocSchema.safeParse(snapshot.data());
  return parsed.success ? parsed.data : null;
}

/** Page `page` (0-based) of an outcome's rows. */
export async function fetchRowsPage(
  db: Firestore,
  companyId: CompanyId,
  jobId: string,
  outcome: ImportRowOutcome,
  page: number,
): Promise<ImportRowsDoc | null> {
  const snapshot = await getDoc(rowDoc(db, companyId, jobId, importRowDocId(outcome, page)));
  const parsed = importRowsDocSchema.safeParse(snapshot.data());
  return parsed.success ? parsed.data : null;
}

export interface SavedMapping {
  id: string;
  template: ImportTemplateDoc;
}

export async function fetchSavedMappings(
  db: Firestore,
  companyId: CompanyId,
): Promise<SavedMapping[]> {
  const snapshot = await getDocs(
    query(collection(db, 'companies', companyId, 'importTemplates'), limit(IMPORT_MAX_TEMPLATES)),
  );
  return snapshot.docs
    .flatMap((d) => {
      const parsed = importTemplateDocSchema.safeParse(d.data());
      return parsed.success ? [{ id: d.id, template: parsed.data }] : [];
    })
    .sort((a, b) => a.template.name.localeCompare(b.template.name));
}
