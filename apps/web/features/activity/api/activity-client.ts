import type { QueryDocumentSnapshot } from 'firebase/firestore';

import { getDb } from '../../../lib/firebase/client';
import { fetchActivityPage, fetchInviteEmails, type ActivityPage } from './audit-page';

/** The Activity page's reads, bound to the app's Firestore (component tests replace this). */
export const loadActivityPage = (
  companyId: string,
  after: QueryDocumentSnapshot | null,
): Promise<ActivityPage> => fetchActivityPage(getDb(), companyId, after);

export const loadInviteEmails = (
  companyId: string,
  inviteIds: readonly string[],
): Promise<Map<string, string>> => fetchInviteEmails(getDb(), companyId, inviteIds);
