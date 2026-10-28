import { randomUUID } from 'node:crypto';

import {
  companyDocSchema,
  subscriptionOperatorEntrySchema,
  resolveCompanyAccess,
  subscriptionDocSchema,
  type Clock,
  type CompanyDoc,
  type CompanyId,
  type SubscriptionDoc,
} from '@pilotbin/shared';
import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';

import { db } from '../core/admin';
import { writeJobAudit } from '../core/audit';
import { jobCompanyCollection, jobCompanyDoc } from '../core/repo';
import { Refusal } from './guards';
import {
  planExtend,
  planSuspend,
  planUnsuspend,
  type CompanyState,
  type Plan,
  type SubscriptionState,
} from './plans';

export type Command = 'extend-trial' | 'suspend-company' | 'unsuspend-company';

export interface CompanyView {
  company: CompanyDoc;
  subscription: SubscriptionDoc;
}

const OPERATOR_AUDIT_LOG = 'operatorAuditLog';

const subscriptionRef = (companyId: CompanyId) =>
  jobCompanyCollection(companyId, 'billing').doc('subscription');

function parseView(companyData: unknown, subscriptionData: unknown): CompanyView {
  const company = companyDocSchema.safeParse(companyData);
  if (!company.success) throw new Refusal('No such company, or its document is not valid.');
  const subscription = subscriptionDocSchema.safeParse(subscriptionData);
  if (!subscription.success) {
    throw new Refusal('The company has no valid subscription document; fix it before acting.');
  }
  return { company: company.data, subscription: subscription.data };
}

/** The company and its subscription, as stored now (for the dry run and the prompt). */
export async function readView(companyId: CompanyId): Promise<CompanyView> {
  const [company, subscription] = await Promise.all([
    jobCompanyDoc(companyId).get(),
    subscriptionRef(companyId).get(),
  ]);
  return parseView(company.data(), subscription.data());
}

export function states(view: CompanyView): { sub: SubscriptionState; company: CompanyState } {
  return {
    sub: {
      status: view.subscription.status,
      trialEndsAtMs: view.subscription.trialEndsAt.toMillis(),
      suspendedFromStatus: view.subscription.suspendedFromStatus,
    },
    company: { status: view.company.status, timeZone: view.company.timezone },
  };
}

export function plan(command: Command, view: CompanyView, until: string, nowMs: number): Plan {
  const { sub, company } = states(view);
  if (command === 'extend-trial') return planExtend(sub, company, until, nowMs);
  if (command === 'suspend-company') return planSuspend(sub);
  return planUnsuspend(sub);
}

const SUMMARIES = {
  'operator.trial_extended': 'Pilotbin extended the free trial',
  'operator.suspended': 'Pilotbin suspended access to this company',
  'operator.unsuspended': 'Pilotbin restored access to this company',
} as const;

export interface ApplyInput {
  command: Command;
  companyId: CompanyId;
  until: string;
  reason: string;
  operatorEmail: string;
  /** The subscription version shown when the operator confirmed. */
  expectedVersion: number;
  clock: Clock;
}

export interface Applied {
  operatorAuditId: string;
  companyAuditId: string;
}

/**
 * One transaction (D-069): re-reads the company and subscription, refuses if the subscription
 * changed since it was shown, decides the plan again, and writes the subscription, the company's
 * access hint, the company audit entry (actor "Pilotbin", no reason) and operatorAuditLog (who
 * and why), sharing one requestId.
 */
export async function applyCommand(input: ApplyInput): Promise<Applied> {
  return db().runTransaction(async (tx: Transaction) => {
    const companyRef = jobCompanyDoc(input.companyId);
    const subRef = subscriptionRef(input.companyId);
    const [companySnap, subSnap] = await Promise.all([tx.get(companyRef), tx.get(subRef)]);
    const view = parseView(companySnap.data(), subSnap.data());
    const sub = view.subscription;
    if (sub.version !== input.expectedVersion) {
      throw new Refusal(
        'The subscription changed since it was shown. Nothing was changed; run it again.',
      );
    }
    const now = input.clock.now();
    const decided = plan(input.command, view, input.until, now.getTime());
    if (decided.kind !== 'change') throw new Refusal(decided.message);
    const { after, action } = decided;

    const operatorRef = db().collection(OPERATOR_AUDIT_LOG).doc();
    const stamp = Timestamp.fromDate(now);
    const changes: Record<string, unknown> = {
      status: after.status,
      updatedAt: stamp,
      version: sub.version + 1,
    };
    if (action === 'operator.trial_extended') {
      changes['trialEndsAt'] = Timestamp.fromMillis(after.trialEndsAtMs);
      changes['trialExtendedBy'] = `operatorAuditLog/${operatorRef.id}`;
    }
    if (action === 'operator.suspended') {
      changes['suspendedAt'] = stamp;
      changes['suspendedFromStatus'] = after.suspendedFromStatus;
    }
    if (action === 'operator.unsuspended') {
      changes['suspendedAt'] = FieldValue.delete();
      changes['suspendedFromStatus'] = FieldValue.delete();
    }
    // Write-side validation: the subscription must still be valid afterwards.
    const next = Object.fromEntries(
      Object.entries({ ...sub, ...changes }).filter(([, v]) => !(v instanceof FieldValue)),
    );
    if (!subscriptionDocSchema.safeParse(next).success) {
      throw new Refusal('The change would leave an invalid subscription; nothing was changed.');
    }

    const requestId = randomUUID();
    const before = { status: sub.status, trialEndsAt: sub.trialEndsAt };
    const metadata: Record<string, string | number> =
      action === 'operator.trial_extended'
        ? {
            statusFrom: sub.status,
            trialEndsAtFrom: sub.trialEndsAt.toMillis(),
            trialEndsAtTo: after.trialEndsAtMs,
          }
        : action === 'operator.suspended'
          ? { statusFrom: sub.status }
          : { statusTo: after.status };

    tx.update(subRef, changes);
    tx.update(companyRef, {
      // The company's own status counts too (D-120): a deactivated company stays read-only.
      accessMode: resolveCompanyAccess(
        view.company.status,
        { status: after.status, trialEndsAtMs: after.trialEndsAtMs },
        now.getTime(),
      ).mode,
      accessModeUpdatedAt: stamp,
    });
    const companyAudit = writeJobAudit(tx, input.companyId, 'operator', {
      action,
      summary: SUMMARIES[action],
      targetType: 'company',
      targetId: input.companyId,
      metadata,
      requestId,
    });
    const entry = subscriptionOperatorEntrySchema.omit({ createdAt: true }).parse({
      action,
      companyId: input.companyId,
      operatorEmail: input.operatorEmail,
      reason: input.reason,
      before,
      after: { status: after.status, trialEndsAt: Timestamp.fromMillis(after.trialEndsAtMs) },
      requestId,
      companyAuditId: companyAudit.id,
    });
    tx.create(operatorRef, { ...entry, createdAt: FieldValue.serverTimestamp() });
    return { operatorAuditId: operatorRef.id, companyAuditId: companyAudit.id };
  });
}
