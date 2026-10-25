import { nameKey, PREFIX_END, type CompanyId } from '@pilotbin/shared';
import { collection, limit, query, where, type Firestore } from 'firebase/firestore';

import { copyBase } from '../copy-name';

/** At most this many earlier copies are read; past it, a copy name may repeat (names aren't unique). */
export const COPY_NAMES_MAX = 100;

/** Items whose `nameLower` starts with "base (copy" (the rules test runs this same query). */
export function copyNamesQuery(db: Firestore, companyId: CompanyId, name: string) {
  const prefix = `${nameKey(copyBase(name))} (copy`;
  return query(
    collection(db, 'companies', companyId, 'items'),
    where('nameLower', '>=', prefix),
    where('nameLower', '<=', `${prefix}${PREFIX_END}`),
    limit(COPY_NAMES_MAX),
  );
}
