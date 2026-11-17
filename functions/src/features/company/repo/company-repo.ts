import {
  companyDocSchema,
  isCompanyId,
  membershipMirrorDocSchema,
  subscriptionDocSchema,
  type CompanyId,
  planDocSchema,
  parsePlatformConfigData,
  TRIAL_CLAIM_ID_PATTERN,
  TRIAL_PLAN_ID,
  trialClaimDocSchema,
  trialClaimExpiresAtMs,
  type CompanyDoc,
  type MemberDoc,
  type MembershipMirrorDoc,
  type PlanDoc,
  type PlatformConfigDoc,
  type SubscriptionDoc,
} from '@pilotbin/shared';
import { Timestamp, type DocumentReference, type Transaction } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { companyCollection, companyDoc } from '../../../core/repo';
import { INITIAL_USAGE, usageRef } from '../../../core/usage';
import { companyRefFor, subscriptionRefFor } from '../../billing/repo/billing-refs';
import { userRef } from '../../profile/repo/users-repo';
import type { TrialClaimIds } from '../service/trial-claims';

function configRef(): DocumentReference {
  return db().doc('platformConfig/global');
}

function planRef(): DocumentReference {
  return db().doc(`plans/${TRIAL_PLAN_ID}`);
}

/**
 * The roles of the caller's ACTIVE memberships, from their mirrors (users/{uid}/memberships),
 * read in the creation transaction (D-106). The mirrors are written in the same transaction as
 * every member change (createCompany, acceptInvite, role changes, removal and leaving), so the
 * query's lock serialises a creation with an invite accepted or a role changed at the same time.
 * A mirror that doesn't parse still counts, with no role: it can't make anyone a manager.
 */
export async function readActiveMembershipRoles(tx: Transaction, uid: string): Promise<unknown[]> {
  const snapshot = await tx.get(
    db().collection(`users/${uid}/memberships`).where('status', '==', 'active'),
  );
  return snapshot.docs.map((doc) => {
    const parsed = membershipMirrorDocSchema.safeParse(doc.data());
    return parsed.success ? parsed.data.role : undefined;
  });
}

/** At most this many of the caller's managed companies are looked at for a sponsor (D-200). */
export const SPONSOR_SCAN_LIMIT = 20;

export interface ManagedCompany {
  companyId: CompanyId;
  company: CompanyDoc;
  subscription: SubscriptionDoc;
}

/**
 * The companies the caller is an active manager of (from their mirrors, at most 20), each with its
 * company document and subscription, read in the creation transaction so a sponsor's free place
 * is locked with the creation (D-200 §3). A company or subscription that is missing or doesn't
 * parse is left out: it can't sponsor anything.
 */
export async function readManagedCompanies(
  tx: Transaction,
  uid: string,
): Promise<ManagedCompany[]> {
  const mirrors = await tx.get(
    db()
      .collection(`users/${uid}/memberships`)
      .where('status', '==', 'active')
      .where('role', '==', 'manager')
      .limit(SPONSOR_SCAN_LIMIT),
  );
  const ids = mirrors.docs.map((doc) => doc.id).filter(isCompanyId);
  if (ids.length === 0) return [];
  const snaps = await tx.getAll(
    ...ids.flatMap((id) => [companyRefFor(id), subscriptionRefFor(id)]),
  );
  const out: ManagedCompany[] = [];
  ids.forEach((companyId, index) => {
    const company = companyDocSchema.safeParse(snaps[index * 2]?.data());
    const subscription = subscriptionDocSchema.safeParse(snaps[index * 2 + 1]?.data());
    if (company.success && subscription.success) {
      out.push({ companyId, company: company.data, subscription: subscription.data });
    }
  });
  return out;
}

function mirrorRef(uid: string, companyId: string): DocumentReference {
  return db().doc(`users/${uid}/memberships/${companyId}`);
}

/** betaAllowlist/{id}: the closed beta's list (D-169); IDs are SHA-256 hex of the email key. */
function betaAllowlistRef(entryId: string): DocumentReference {
  if (!/^[0-9a-f]{64}$/.test(entryId)) throw new Error('Invalid beta allowlist ID');
  return db().doc(`betaAllowlist/${entryId}`);
}

/** trialClaims/{id}: top-level, server-only, not tenant data (D-057). IDs are HMAC hex. */
function trialClaimRef(claimId: string): DocumentReference {
  if (!TRIAL_CLAIM_ID_PATTERN.test(claimId)) throw new Error('Invalid trial claim ID');
  return db().doc(`trialClaims/${claimId}`);
}

/** What the transaction saw for one trial claim: absent, or present with its usable fields. */
export type ClaimState =
  { exists: false } | { exists: true; firstClaimedAt: Timestamp | null; claimCount: number };

function claimState(snapshot: { exists: boolean; data(): unknown } | undefined): ClaimState {
  if (snapshot?.exists !== true) return { exists: false };
  // Any document at this ID proves a claim, even a malformed one; it is rewritten valid below.
  const parsed = trialClaimDocSchema.safeParse(snapshot.data());
  return parsed.success
    ? {
        exists: true,
        firstClaimedAt: parsed.data.firstClaimedAt as Timestamp,
        claimCount: parsed.data.claimCount,
      }
    : { exists: true, firstClaimedAt: null, claimCount: 0 };
}

export interface CreationSnapshot {
  companyExists: boolean;
  companyCreatedBy: unknown;
  config: PlatformConfigDoc;
  plan: PlanDoc;
  /** undefined when users/{uid} does not exist yet. */
  user: { companiesCreatedCount: unknown; displayName: unknown } | undefined;
  claims: { email: ClaimState; uid: ClaimState };
  /** The caller's verified email is on the closed beta's allowlist (D-169). */
  allowlisted: boolean;
}

/**
 * All reads of the creation transaction, done first (Firestore requires reads before writes).
 * Config and plan are validated here: missing or invalid config fails closed (D-031), never
 * falls back to a constant.
 */
export async function readForCreation(
  tx: Transaction,
  context: CompanyContext,
  claimIds: TrialClaimIds,
  allowlistId: string,
): Promise<CreationSnapshot> {
  const [company, config, plan, user, emailClaim, uidClaim, allowlist] = await tx.getAll(
    companyDoc(context),
    configRef(),
    planRef(),
    userRef(context.uid),
    trialClaimRef(claimIds.email),
    trialClaimRef(claimIds.uid),
    betaAllowlistRef(allowlistId),
  );
  const parsedConfig = parsePlatformConfigData(config?.data());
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
    claims: { email: claimState(emailClaim), uid: claimState(uidClaim) },
    allowlisted: allowlist?.exists === true,
  };
}

export interface CompanyDocs {
  company: CompanyDoc;
  member: MemberDoc;
  mirror: MembershipMirrorDoc;
  subscription: SubscriptionDoc;
}

/**
 * Queues the company documents, including its usage counters (one active member, D-067);
 * nothing is written unless the transaction commits.
 */
export function createCompanyDocs(tx: Transaction, context: CompanyContext, docs: CompanyDocs) {
  tx.create(companyDoc(context), docs.company);
  tx.create(usageRef(context), INITIAL_USAGE);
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

/**
 * Records trial use for both keys in the creation transaction (D-057): a new claim is created,
 * an existing one gets its count, last-claimed time and expiry (3 years on, D-188) updated.
 * Nothing else is stored.
 */
export function recordTrialClaims(
  tx: Transaction,
  claimIds: TrialClaimIds,
  claims: CreationSnapshot['claims'],
  now: Timestamp,
): void {
  for (const kind of ['email', 'uid'] as const) {
    const state = claims[kind];
    tx.set(
      trialClaimRef(claimIds[kind]),
      trialClaimDocSchema.parse({
        kind,
        keyVersion: 1,
        firstClaimedAt: state.exists && state.firstClaimedAt !== null ? state.firstClaimedAt : now,
        lastClaimedAt: now,
        claimCount: (state.exists ? state.claimCount : 0) + 1,
        // Deleted by the TTL policy 3 years after this trial (D-188); a later trial moves it.
        expiresAt: Timestamp.fromMillis(trialClaimExpiresAtMs(now.toMillis())),
      }),
    );
  }
}
