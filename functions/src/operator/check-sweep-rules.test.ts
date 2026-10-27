import { describe, expect, it } from 'vitest';

import {
  accountRun,
  isLeftoverAccount,
  isLeftoverCompany,
  leftBehindLines,
  leftoverLines,
  MIN_AGE_MS,
} from './check-sweep-rules';

/** cloud-check-items' leftovers: only its own, by its naming, and only once old enough. */
const NOW = Date.UTC(2026, 9, 27, 18);
const OLD = NOW - MIN_AGE_MS;
const RUN = '0a1b2c3d';
const email = (role: string, run = RUN) => `cloud-check-${run}-${role}@example.com`;

describe('the check accounts', () => {
  it("are the items check's three roles of one run, at example.com", () => {
    expect(accountRun(email('manager'))).toBe(RUN);
    expect(accountRun(email('employee'))).toBe(RUN);
    expect(accountRun(email('outsider'))).toBe(RUN);
    for (const other of [
      'cloud-check-0a1b2c3d-trials@example.com', // the trials check's
      'cloud-check-0a1b2c3d-photos-manager@example.com', // the photos check's
      'cloud-check-0A1B2C3D-manager@example.com',
      'cloud-check-0a1b2c3-manager@example.com',
      'cloud-check-0a1b2c3d-manager@example.org',
      'xcloud-check-0a1b2c3d-manager@example.com',
      'cloud-check-0a1b2c3d-manager@example.com.evil.test',
      'owner@pilotbin.app',
      '',
      undefined,
    ]) {
      expect(accountRun(other), String(other)).toBeNull();
    }
  });

  it('are left over only once at least two hours old', () => {
    expect(isLeftoverAccount({ email: email('manager'), createdMs: OLD }, NOW)).toBe(true);
    expect(isLeftoverAccount({ email: email('manager'), createdMs: OLD + 1 }, NOW)).toBe(false);
    expect(isLeftoverAccount({ email: 'owner@pilotbin.app', createdMs: 0 }, NOW)).toBe(false);
  });
});

describe('the check companies', () => {
  const company = (fields: Partial<Parameters<typeof isLeftoverCompany>[0]> = {}) => ({
    name: `Cloud check ${RUN} a`,
    createdMs: OLD,
    memberEmails: [email('manager'), email('employee'), email('outsider')],
    ...fields,
  });

  it('a, b, or the employee-made one, old enough, whose members are all of that run', () => {
    expect(isLeftoverCompany(company(), NOW)).toBe(true);
    expect(isLeftoverCompany(company({ name: `Cloud check ${RUN} b` }), NOW)).toBe(true);
    expect(isLeftoverCompany(company({ name: `Cloud check ${RUN}` }), NOW)).toBe(true);
  });

  it('never a company with anyone else in it, of another run, or with no members', () => {
    expect(
      isLeftoverCompany(company({ memberEmails: [email('manager'), 'owner@pilotbin.app'] }), NOW),
    ).toBe(false);
    expect(isLeftoverCompany(company({ memberEmails: [email('manager', 'ffffffff')] }), NOW)).toBe(
      false,
    );
    expect(isLeftoverCompany(company({ memberEmails: [] }), NOW)).toBe(false);
    // The trials check names its company the same way; its account isn't one of these.
    expect(
      isLeftoverCompany(
        company({
          name: `Cloud check ${RUN}`,
          memberEmails: [`cloud-check-${RUN}-trials@example.com`],
        }),
        NOW,
      ),
    ).toBe(false);
  });

  it('never one named any other way, or too new', () => {
    for (const name of [
      'Cloud check café',
      `Cloud check ${RUN} photos a`, // the photos check's
      `Cloud check ${RUN} c`,
      `cloud check ${RUN} a`,
      `Cloud check ${RUN} a `,
      `My Cloud check ${RUN} a`,
      'Harbour Signs',
    ]) {
      expect(isLeftoverCompany(company({ name }), NOW), name).toBe(false);
    }
    expect(isLeftoverCompany(company({ createdMs: OLD + 1 }), NOW)).toBe(false);
  });
});

describe('the lines', () => {
  const found = {
    companies: [{ id: 'a'.repeat(32), name: `Cloud check ${RUN} a` }],
    accounts: [{ uid: 'uidA', email: email('manager') }],
  };

  it('dry run first, then what was deleted; and what a failed cleanup left behind', () => {
    expect(leftoverLines(found, 'dry-run')).toEqual([
      `WOULD DELETE leftover company ${'a'.repeat(32)} (Cloud check ${RUN} a)`,
      `WOULD DELETE leftover account ${email('manager')}`,
    ]);
    expect(leftoverLines(found, 'deleted')[0]).toMatch(/^DELETED leftover company /);
    expect(leftBehindLines(found)).toEqual([
      `LEFT BEHIND company ${'a'.repeat(32)}`,
      `LEFT BEHIND account ${email('manager')}`,
    ]);
  });
});
