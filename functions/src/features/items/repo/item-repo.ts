import type { DocumentReference } from 'firebase-admin/firestore';

import type { CompanyContext } from '../../../core/company-context';
import { companyCollection, companyDoc } from '../../../core/repo';

/** An item of the verified company (the ID is checked by the schema). */
export function itemRef(context: CompanyContext, id: string): DocumentReference {
  return companyCollection(context, 'items').doc(id);
}

/** The company document, for its unit list (settings.units). */
export function companyRef(context: CompanyContext): DocumentReference {
  return companyDoc(context);
}
