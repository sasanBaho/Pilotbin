import type { CompanyStatus, OperatorAction, SubscriptionStatus } from '@pilotbin/shared';

/**
 * What each operator command would change, decided from the stored state alone (D-069). Pure:
 * the command line shows the plan, and the transaction decides it again from what it reads.
 */
export const MAX_EXTENSION_DAYS = 90;

export type RestorableStatus = Exclude<SubscriptionStatus, 'suspended'>;

/**
 * The operator actions that change a subscription: not the D-070 settings migration, and not the
 * D-177 deletions (named, so a new operator action never becomes a subscription change by default).
 */
export type SubscriptionAction = Extract<
  OperatorAction,
  'operator.trial_extended' | 'operator.suspended' | 'operator.unsuspended'
>;

export interface SubscriptionState {
  status: SubscriptionStatus;
  trialEndsAtMs: number;
  suspendedFromStatus?: RestorableStatus | undefined;
}

export interface CompanyState {
  status: CompanyStatus;
  timeZone: string;
}

export interface After {
  status: SubscriptionStatus;
  trialEndsAtMs: number;
  /** Set on suspend; `null` removes it on unsuspend; absent leaves it alone. */
  suspendedFromStatus?: RestorableStatus | null;
}

export type Plan =
  | { kind: 'change'; action: SubscriptionAction; after: After }
  | { kind: 'noop'; message: string }
  | { kind: 'refuse'; message: string };

// Dates in the company's time zone ------------------------------------------------------------

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function zonedParts(ms: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
}

/** The UTC offset of `timeZone` at `ms`, in ms (local minus UTC). */
function offsetAt(ms: number, timeZone: string): number {
  const p = zonedParts(ms, timeZone);
  const local = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return local - Math.floor(ms / 1000) * 1000;
}

/**
 * 23:59:59.999 on `date` (YYYY-MM-DD) in `timeZone`, as epoch ms; null for an invalid date or
 * when that local time does not exist (checked by formatting the result back).
 */
export function endOfDayMs(date: string, timeZone: string): number | null {
  const match = DATE.exec(date);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const wall = Date.UTC(year, month - 1, day, 23, 59, 59, 999);
  const check = new Date(wall);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1) return null;
  if (check.getUTCDate() !== day) return null;
  let ms = wall - offsetAt(wall, timeZone);
  ms = wall - offsetAt(ms, timeZone);
  const back = zonedParts(ms, timeZone);
  const same =
    back.year === year &&
    back.month === month &&
    back.day === day &&
    back.hour === 23 &&
    back.minute === 59 &&
    back.second === 59;
  return same ? ms : null;
}

/** Today's date (YYYY-MM-DD) in `timeZone`, plus `days`. */
export function dateInZone(ms: number, timeZone: string, days = 0): string {
  const p = zonedParts(ms, timeZone);
  const shifted = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return shifted.toISOString().slice(0, 10);
}

// Plans ---------------------------------------------------------------------------------------

/**
 * extend-trial (D-069 decision 5): a trial (running or ended) runs until the end of `until` in
 * the company's time zone. Absolute, so running it twice changes nothing the second time.
 * Never shortens, never past 90 days from today, never for a paid, suspended or deleting company.
 */
export function planExtend(
  sub: SubscriptionState,
  company: CompanyState,
  until: string,
  nowMs: number,
): Plan {
  // A deactivated company's trial may still be extended (D-120): it shows once reactivated.
  if (company.status === 'deletion_pending') {
    return { kind: 'refuse', message: 'The company is being deleted; its trial cannot change.' };
  }
  if (sub.status === 'suspended') {
    return { kind: 'refuse', message: 'The company is suspended. Unsuspend it first.' };
  }
  if (sub.status !== 'trialing' && sub.status !== 'trial_expired') {
    return {
      kind: 'refuse',
      message: `The subscription is ${sub.status}; only a trial can be extended (billing owns the rest).`,
    };
  }
  const untilMs = endOfDayMs(until, company.timeZone);
  if (untilMs === null) return { kind: 'refuse', message: 'Not a valid date (use YYYY-MM-DD).' };
  if (untilMs <= nowMs) return { kind: 'refuse', message: 'That date has already ended.' };
  const capMs = endOfDayMs(
    dateInZone(nowMs, company.timeZone, MAX_EXTENSION_DAYS),
    company.timeZone,
  );
  if (capMs === null || untilMs > capMs) {
    return {
      kind: 'refuse',
      message: `That is more than ${String(MAX_EXTENSION_DAYS)} days from today.`,
    };
  }
  if (untilMs < sub.trialEndsAtMs) {
    return {
      kind: 'refuse',
      message: 'That is earlier than the current trial end; this never shortens a trial.',
    };
  }
  if (untilMs === sub.trialEndsAtMs && sub.status === 'trialing') {
    return { kind: 'noop', message: 'The trial already ends then. Nothing to do.' };
  }
  return {
    kind: 'change',
    action: 'operator.trial_extended',
    after: { status: 'trialing', trialEndsAtMs: untilMs },
  };
}

/** suspend-company: blocks the company and remembers the status to restore. */
export function planSuspend(sub: SubscriptionState): Plan {
  if (sub.status === 'suspended') {
    return { kind: 'noop', message: 'The company is already suspended. Nothing to do.' };
  }
  return {
    kind: 'change',
    action: 'operator.suspended',
    after: {
      status: 'suspended',
      trialEndsAtMs: sub.trialEndsAtMs,
      suspendedFromStatus: sub.status,
    },
  };
}

/** unsuspend-company: restores the status saved by suspend-company (D-069 decision 3). */
export function planUnsuspend(sub: SubscriptionState): Plan {
  if (sub.status !== 'suspended') {
    return { kind: 'noop', message: 'The company is not suspended. Nothing to do.' };
  }
  if (sub.suspendedFromStatus === undefined) {
    return {
      kind: 'refuse',
      message:
        'This suspension has no saved status to restore (it was not made by suspend-company).',
    };
  }
  return {
    kind: 'change',
    action: 'operator.unsuspended',
    after: {
      status: sub.suspendedFromStatus,
      trialEndsAtMs: sub.trialEndsAtMs,
      suspendedFromStatus: null,
    },
  };
}
