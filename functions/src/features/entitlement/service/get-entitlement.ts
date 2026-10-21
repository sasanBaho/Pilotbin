import {
  resolveAccessMode,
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
import { companyCollection } from '../../../core/repo';
import { usageRef } from '../../../core/usage';

/**
 * The company's entitlement for display (D-067, ARCHITECTURE §12): access mode, subscription
 * status, trial end and whether to show the trial banner (D-065) for every member; plan limits
 * and member usage for managers only. Class `billing`: a blocked company gets
 * ENTITLEMENT_BLOCKED from the wrapper, which the UI shows as the blocked screen. Read-only:
 * no transaction, nothing written. Missing or malformed documents fail closed (INTERNAL).
 */
export async function getEntitlement(
  context: CompanyContext,
  clock: Clock = systemClock,
): Promise<GetEntitlementResult> {
  const [subscription, config] = await Promise.all([
    companyCollection(context, 'billing').doc('subscription').get(),
    platformConfigRef().get(),
  ]);
  const sub = subscriptionDocSchema.safeParse(
    subscription.exists ? subscription.data() : undefined,
  );
  if (!sub.success) throw new AppError('INTERNAL', 'subscription_unavailable');
  const { trialBannerDays } = parsePlatformConfig(config);
  const nowMs = clock.now().getTime();
  const trialEndsAtMs = sub.data.trialEndsAt.toMillis();
  const accessMode = resolveAccessMode(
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
    subscriptionStatus: sub.data.status,
    trialEndsAt: trialEndsAtMs,
    showTrialBanner: showTrialBanner(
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
