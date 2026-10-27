import type { CompanyId } from '@pilotbin/shared';

/**
 * cloud-check-items' leftovers (runbook §13.5): the companies and accounts an earlier run made and
 * couldn't delete (a failed cleanup, or a run stopped half-way). Only the check's own, by its own
 * naming, and only once old enough that no run can still be using them:
 *
 * - an **account** whose email is `cloud-check-<run>-manager|employee|outsider@example.com`
 *   (`<run>` is 8 lower-case hex digits) and that was made at least `MIN_AGE_MS` ago;
 * - a **company** named `Cloud check <run>`, `Cloud check <run> a` or `… b`, made at least
 *   `MIN_AGE_MS` ago, with at least one member, **every** member being an account of that same
 *   run. A company with anyone else in it, or named any other way, is never touched.
 *
 * The other checks (trials, photos, members) name theirs differently and are left alone.
 */
export const MIN_AGE_MS = 2 * 60 * 60 * 1000;

const ACCOUNT = /^cloud-check-([0-9a-f]{8})-(?:manager|employee|outsider)@example\.com$/;
const COMPANY = /^Cloud check ([0-9a-f]{8})(?: [ab])?$/;

/** The run an account belongs to, or null when it isn't one of the check's. */
export function accountRun(email: string | undefined): string | null {
  return ACCOUNT.exec(email ?? '')?.[1] ?? null;
}

export interface AccountFacts {
  email: string | undefined;
  createdMs: number;
}

export interface CompanyFacts {
  name: string;
  createdMs: number;
  memberEmails: readonly string[];
}

export function isLeftoverAccount(account: AccountFacts, nowMs: number): boolean {
  return accountRun(account.email) !== null && nowMs - account.createdMs >= MIN_AGE_MS;
}

export function isLeftoverCompany(company: CompanyFacts, nowMs: number): boolean {
  const run = COMPANY.exec(company.name)?.[1];
  if (run === undefined || nowMs - company.createdMs < MIN_AGE_MS) return false;
  return (
    company.memberEmails.length > 0 &&
    company.memberEmails.every((email) => accountRun(email) === run)
  );
}

export interface Leftovers {
  companies: Array<{ id: CompanyId; name: string }>;
  accounts: Array<{ uid: string; email: string }>;
}

/** What `--sweep-leftovers` would delete, or did: one line each, the IDs and emails named. */
export function leftoverLines(leftovers: Leftovers, mode: 'dry-run' | 'deleted'): string[] {
  const verb = mode === 'dry-run' ? 'WOULD DELETE' : 'DELETED';
  return [
    ...leftovers.companies.map((c) => `${verb} leftover company ${c.id} (${c.name})`),
    ...leftovers.accounts.map((a) => `${verb} leftover account ${a.email}`),
  ];
}

/** After a cleanup that failed: what this run left behind, so it can be found. */
export function leftBehindLines(left: Leftovers): string[] {
  return [
    ...left.companies.map((c) => `LEFT BEHIND company ${c.id}`),
    ...left.accounts.map((a) => `LEFT BEHIND account ${a.email}`),
  ];
}
