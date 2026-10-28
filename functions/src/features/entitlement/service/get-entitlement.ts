import {
  companyDocSchema,
  resolveCompanyAccess,
  showTrialBanner,
  subscriptionDocSchema,
  systemClock,
  usageDocSchema,
  type Clock,
  type GetEntitlementResult,
} from '@pilotbin/shared';

import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { readPlanLimits } from '../../../core/plan-limits';
import { parsePlatformConfig, platformConfigRef } from '../../../core/platform-config';
import { companyCollection, companyDoc } from '../../../core/repo';
import { usageRef } from '../../../core/usage';

/**
 * The company's entitlement for display (D-067, ARCHITECTURE §12): access mode and why it is
 * read-only (D-120: the company's own status counts, so it reads the company too), subscription
 * status, trial end and whether to show the trial banner (D-065) for every member; plan limits
 * and member usage for managers only. Class `billing`: a blocked company gets
 * ENTITLEMENT_BLOCKED from the wrapper, which the UI shows as the blocked screen. Read-only:
 * no transaction, nothing written. Missing or malformed documents fail closed (INTERNAL).
 */
export async function getEntitlement(
  context: CompanyContext,
  clock: Clock = systemClock,
): Promise<GetEntitlementResult> {
  const [subscription, company, config] = await Promise.all([
    companyCollection(context, 'billing').doc('subscription').get(),
    companyDoc(context).get(),
    platformConfigRef().get(),
  ]);
  const parsedCompany = companyDocSchema.safeParse(company.exists ? company.data() : undefined);
  if (!parsedCompany.success) throw new AppError('INTERNAL', 'company_unavailable');
  const companyStatus = parsedCompany.data.status;
  const sub = subscriptionDocSchema.safeParse(
    subscription.exists ? subscription.data() : undefined,
  );
  if (!sub.success) throw new AppError('INTERNAL', 'subscription_unavailable');
  const { trialBannerDays } = parsePlatformConfig(config);
  const nowMs = clock.now().getTime();
  const trialEndsAtMs = sub.data.trialEndsAt.toMillis();
  const { mode: accessMode, readOnlyReason } = resolveCompanyAccess(
    companyStatus,
    {
      status: sub.data.status,
      trialEndsAtMs,
      currentPeriodEndMs: sub.data.currentPeriodEnd?.toMillis(),
      graceEndsAtMs: sub.data.graceEndsAt?.toMillis(),
    },
    nowMs,
  );
  const result: GetEntitlementResult = {
    accessMode,
    readOnlyReason,
    subscriptionStatus: sub.data.status,
    trialEndsAt: trialEndsAtMs,
    // While deactivated, the deactivation is what the page says, not the trial (D-120).
    showTrialBanner:
      readOnlyReason !== 'deactivated' &&
      showTrialBanner(
        { accessMode, status: sub.data.status, trialEndsAtMs },
        nowMs,
        trialBannerDays,
      ),
  };
  if (context.role !== 'manager') return result;

  const [limits, usageSnapshot] = await Promise.all([
    readPlanLimits(context),
    usageRef(context).get(),
  ]);
  const usage = usageDocSchema.safeParse(usageSnapshot.exists ? usageSnapshot.data() : undefined);
  if (!usage.success) throw new AppError('INTERNAL', 'usage_unavailable');
  return {
    ...result,
    plan: {
      planId: sub.data.planId,
      limits,
      usage: {
        activeMembers: usage.data.activeMemberCount,
        pendingInvites: usage.data.pendingInviteCount,
      },
    },
  };
}
