import { planDocSchema, type PlanDoc } from '../schemas/documents';

/** The plan limits a company is held to (DATABASE_SCHEMA §3.26), e.g. maxMembers. */
export const PLAN_LIMIT_KEYS = Object.keys(planDocSchema.shape.limits.shape) as Array<
  keyof PlanDoc['limits']
>;
export type PlanLimitKey = (typeof PLAN_LIMIT_KEYS)[number];

export type PlanLimits = Record<PlanLimitKey, number>;

export function isPlanLimitKey(value: unknown): value is PlanLimitKey {
  return typeof value === 'string' && (PLAN_LIMIT_KEYS as readonly string[]).includes(value);
}

/**
 * The effective value of one limit (D-061): the subscription's override for that key if there is
 * one (operator scripts set them, D-016), otherwise the plan's value. An override may raise or
 * lower the plan value, including to 0. Overrides for other keys are ignored.
 */
export function getLimit(
  plan: Pick<PlanDoc, 'limits'>,
  overrides: Readonly<Record<string, number>> | undefined,
  key: PlanLimitKey,
): number {
  const override = overrides?.[key];
  return override ?? plan.limits[key];
}

/** All effective limits of a plan with its overrides. */
export function effectiveLimits(
  plan: Pick<PlanDoc, 'limits'>,
  overrides: Readonly<Record<string, number>> | undefined,
): PlanLimits {
  return Object.fromEntries(
    PLAN_LIMIT_KEYS.map((key) => [key, getLimit(plan, overrides, key)]),
  ) as PlanLimits;
}

/** True when `current + adding` stays within `limit` (the limit itself is allowed). */
export function withinLimit(limit: number, current: number, adding = 1): boolean {
  return current + adding <= limit;
}
