import {
  planDocSchema,
  platformConfigDocSchema,
  TRIAL_PLAN_ID,
  type CompanyDoc,
  type MemberDoc,
  type MembershipMirrorDoc,
  type PlanDoc,
  type PlatformConfigDoc,
  type SubscriptionDoc,
} from '@pilotbin/shared';
import type { DocumentReference, Transaction } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { companyCollection, companyDoc } from '../../../core/repo';
import { userRef } from '../../profile/repo/users-repo';

function configRef(): DocumentReference {
  return db().doc('platformConfig/global');
}

function planRef(): DocumentReference {
  return db().doc(`plans/${TRIAL_PLAN_ID}`);
}

function mirrorRef(uid: string, companyId: string): DocumentReference {
  return db().doc(`users/${uid}/memberships/${companyId}`);
}

export interface CreationSnapshot {
  companyExists: boolean;
  companyCreatedBy: unknown;
  config: PlatformConfigDoc;
  plan: PlanDoc;
  /** undefined when users/{uid} does not exist yet. */
  user: { companiesCreatedCount: unknown; displayName: unknown } | undefined;
}

/**
 * All reads of the creation transaction, done first (Firestore requires reads before writes).
 * Config and plan are validated here: missing or invalid config fails closed (D-031), never
 * falls back to a constant.
 */
export async function readForCreation(
  tx: Transaction,
  context: CompanyContext,
): Promise<CreationSnapshot> {
  const [company, config, plan, user] = await tx.getAll(
    companyDoc(context),
    configRef(),
    planRef(),
    userRef(context.uid),
  );
  const parsedConfig = platformConfigDocSchema.safeParse(config?.data());
  if (!parsedConfig.success) throw new AppError('INTERNAL', 'platform_config_unavailable');
  const parsedPlan = planDocSchema.safeParse(plan?.data());
  if (!parsedPlan.success || !parsedPlan.data.active) {
    throw new AppError('INTERNAL', 'trial_plan_unavailable');
  }
  const userData = user?.exists === true ? user.data() : undefined;
  return {
    companyExists: company?.exists === true,
    companyCreatedBy: company?.get('createdBy'),
    config: parsedConfig.data,
    plan: parsedPlan.data,
    user:
      userData === undefined
        ? undefined
        : {
            companiesCreatedCount: userData['companiesCreatedCount'],
            displayName: userData['displayName'],
          },
  };
}

export interface CompanyDocs {
  company: CompanyDoc;
  member: MemberDoc;
  mirror: MembershipMirrorDoc;
  subscription: SubscriptionDoc;
}

/** Queues the four company documents; nothing is written unless the transaction commits. */
export function createCompanyDocs(tx: Transaction, context: CompanyContext, docs: CompanyDocs) {
  tx.create(companyDoc(context), docs.company);
  tx.create(companyCollection(context, 'members').doc(context.uid), docs.member);
  tx.create(companyCollection(context, 'billing').doc('subscription'), docs.subscription);
  tx.create(mirrorRef(context.uid, context.companyId), docs.mirror);
}

/** Creates users/{uid} if missing, otherwise bumps the server-owned counter (D-034). */
export function recordCompanyCreated(
  tx: Transaction,
  uid: string,
  update:
    | { kind: 'create'; profile: Record<string, unknown> }
    | { kind: 'update'; fields: Record<string, unknown> },
): void {
  if (update.kind === 'create') tx.create(userRef(uid), update.profile);
  else tx.update(userRef(uid), update.fields);
}
