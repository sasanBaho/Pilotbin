import { auditEntryDocSchema, type AuditEntryDoc } from '@pilotbin/shared';
import {
  collection,
  doc,
  documentId,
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
 * The company's audit log for the Activity page (D-069 task 6). Rules let only its active
 * managers read it (D-050); everyone else gets the same permission-denied.
 */
export const ACTIVITY_PAGE_SIZE = 25;

export interface ActivityEntry {
  id: string;
  entry: AuditEntryDoc;
}

export interface ActivityPage {
  entries: ActivityEntry[];
  /** Documents on this page that failed the schema; skipped and counted, never shown. */
  malformed: number;
  /** Where the next page starts; null when this page was the last. */
  cursor: QueryDocumentSnapshot | null;
}

/**
 * One page, newest first. Ties on `createdAt` are broken by document ID (descending), and the
 * next page starts after the last *document* of this one, so entries that share a timestamp are
 * never repeated or skipped across pages. One-time read, no listener (D-069 decision 9).
 * Served by the automatic single-field index on `createdAt`; no composite index.
 */
export async function fetchActivityPage(
  db: Firestore,
  companyId: string,
  after: QueryDocumentSnapshot | null,
): Promise<ActivityPage> {
  const constraints = [
    orderBy('createdAt', 'desc'),
    // Firestore would add this implicitly; it is explicit so the tie-break is visible here.
    orderBy(documentId(), 'desc'),
    ...(after === null ? [] : [startAfter(after)]),
    limit(ACTIVITY_PAGE_SIZE),
  ];
  const snapshot = await getDocs(
    query(collection(db, 'companies', companyId, 'auditLog'), ...constraints),
  );
  const entries: ActivityEntry[] = [];
  let malformed = 0;
  for (const d of snapshot.docs) {
    const parsed = auditEntryDocSchema.safeParse(d.data());
    if (parsed.success) entries.push({ id: d.id, entry: parsed.data });
    else malformed += 1;
  }
  const last = snapshot.docs.at(-1);
  return {
    entries,
    malformed,
    cursor: snapshot.docs.length === ACTIVITY_PAGE_SIZE && last !== undefined ? last : null,
  };
}

/**
 * The invited email of each invite, for the invite.* sentences (D-069 decision 8): managers can
 * read invites. A missing or unreadable invite is simply absent (the sentence has a fallback).
 * The audit log itself never stores the email.
 */
export async function fetchInviteEmails(
  db: Firestore,
  companyId: string,
  inviteIds: readonly string[],
): Promise<Map<string, string>> {
  const emails = new Map<string, string>();
  await Promise.all(
    [...new Set(inviteIds)].map(async (id) => {
      try {
        const snapshot = await getDoc(doc(db, 'companies', companyId, 'invites', id));
        const email: unknown = snapshot.get('email');
        if (typeof email === 'string' && email !== '') emails.set(id, email);
      } catch {
        // Unreadable: the fallback wording is used.
      }
    }),
  );
  return emails;
}
