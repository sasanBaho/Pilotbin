import { auditEntryDocSchema, type CompanyId } from '@pilotbin/shared';
import {
  FieldValue,
  type DocumentReference,
  type Timestamp,
  type Transaction,
} from 'firebase-admin/firestore';
import type { z } from 'zod';

import type { CompanyContext } from './company-context';
import { companyCollection, jobCompanyCollection } from './repo';

/** What a service supplies; the actor and timestamp come from the context and the server. */
const auditInputSchema = auditEntryDocSchema.omit({
  actorType: true,
  actorUid: true,
  actorName: true,
  createdAt: true,
});
export type AuditInput = z.input<typeof auditInputSchema>;

const ACTOR_NAME_MAX = 80;

/**
 * Writes one immutable audit entry (DATABASE_SCHEMA §3.24) inside the caller's transaction, so
 * the entry exists exactly when the audited change does. The company and actor come only from
 * the verified CompanyContext. An entry that fails the schema is a programming error: it throws
 * (→ INTERNAL) and the transaction writes nothing.
 *
 * Its time is the server's at the commit, unless `options.at` gives the time the caller wrote its
 * own documents with: an import's entries take the row's time, so an item, its starting stock and
 * its entries share one (the owner's staging test showed "added" a minute after the stock).
 */
export function writeAudit(
  tx: Transaction,
  context: CompanyContext,
  entry: AuditInput,
  options: { at?: Timestamp } = {},
): DocumentReference {
  const parsed = auditInputSchema.safeParse(entry);
  if (!parsed.success) throw new Error('Invalid audit entry');
  const ref = companyCollection(context, 'auditLog').doc();
  tx.create(ref, {
    ...parsed.data,
    actorType: 'user',
    actorUid: context.uid,
    ...(context.displayName === null
      ? {}
      : { actorName: context.displayName.slice(0, ACTOR_NAME_MAX) }),
    createdAt: options.at ?? FieldValue.serverTimestamp(),
  });
  return ref;
}

/** How customers' managers see actions taken by Pilotbin itself (jobs and operators, D-069). */
export const JOB_ACTOR_NAME = 'Pilotbin';

/**
 * Writes one audit entry for a trusted job (D-069): `system` for the scheduled sweep,
 * `operator` for the operator scripts. There is no user, so no actorUid; the actor name is
 * always "Pilotbin", never the operator's identity (that is in operatorAuditLog only).
 */
export function writeJobAudit(
  tx: Transaction,
  companyId: CompanyId,
  actorType: 'system' | 'operator',
  entry: AuditInput,
): DocumentReference {
  const parsed = auditInputSchema.safeParse(entry);
  if (!parsed.success) throw new Error('Invalid audit entry');
  const ref = jobCompanyCollection(companyId, 'auditLog').doc();
  tx.create(ref, {
    ...parsed.data,
    actorType,
    actorName: JOB_ACTOR_NAME,
    createdAt: FieldValue.serverTimestamp(),
  });
  return ref;
}
