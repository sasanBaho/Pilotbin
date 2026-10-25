import type { CompanyId } from '@pilotbin/shared';
import { getDocs } from 'firebase/firestore';

import { getDb } from '../../../lib/firebase/client';
import { copyNamesQuery } from './copy-names-query';

/**
 * The name keys of items already named "Base (copy…)", active or archived, for the copy name
 * (D-098): one prefix query on `nameLower` (automatic single-field index), at most 100 reads.
 * A failure is an empty set: the copy is then "Base (copy)", which the person can change.
 */
export async function loadCopyNames(companyId: CompanyId, name: string): Promise<Set<string>> {
  try {
    const snapshot = await getDocs(copyNamesQuery(getDb(), companyId, name));

    return new Set(
      snapshot.docs.flatMap((d) => {
        const key: unknown = d.get('nameLower');
        return typeof key === 'string' ? [key] : [];
      }),
    );
  } catch {
    return new Set();
  }
}
