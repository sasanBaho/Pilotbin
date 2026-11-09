import { describe, expect, it } from 'vitest';

import {
  auditEntryDocSchema,
  companyDocSchema,
  createCompanyInputSchema,
  memberDocSchema,
  featureFlagOn,
  parsePlatformConfigData,
  platformConfigDocSchema,
  subscriptionDocSchema,
  userDocSchema,
} from './documents';
import { REQUEST_ID, validDocs } from './test-fixtures';

const user = validDocs['users/{uid}'];
const member = validDocs['companies/{cid}/members/{uid}'];
const company = validDocs['companies/{cid}'];
const subscription = validDocs['companies/{cid}/billing/{docId}'];
const audit = validDocs['companies/{cid}/auditLog/{auditId}'];
const config = validDocs['platformConfig/{docId}'];

describe('member and role fields (D-024: exactly two roles)', () => {
  it.each(['admin', 'owner', 'platformAdmin', 'Manager'])('rejects role %s', (role) => {
    expect(memberDocSchema.safeParse({ ...member, role }).success).toBe(false);
  });

  it('rejects unknown member statuses', () => {
    expect(memberDocSchema.safeParse({ ...member, status: 'invited' }).success).toBe(false);
  });
});

describe('userDocSchema', () => {
  it('rejects privilege-looking extra keys', () => {
    for (const extra of [{ role: 'manager' }, { isAdmin: true }, { platformAdmin: true }]) {
      expect(userDocSchema.safeParse({ ...user, ...extra }).success).toBe(false);
    }
  });

  it('rejects a negative company counter', () => {
    expect(userDocSchema.safeParse({ ...user, companiesCreatedCount: -1 }).success).toBe(false);
  });

  it('may record the Terms and Privacy version agreed to, and when (D-171)', () => {
    const accepted = { ...user, termsVersion: '2026-11-09', termsAcceptedAt: user.createdAt };
    expect(userDocSchema.safeParse(accepted).success).toBe(true);
    expect(userDocSchema.safeParse({ ...user, termsVersion: '' }).success).toBe(false);
    expect(userDocSchema.safeParse({ ...user, termsAcceptedAt: '2026-11-09' }).success).toBe(false);
  });
});

describe('companyDocSchema', () => {
  it('rejects an unknown access mode and an invalid timezone', () => {
    expect(companyDocSchema.safeParse({ ...company, accessMode: 'admin' }).success).toBe(false);
    expect(companyDocSchema.safeParse({ ...company, timezone: 'Mars/Base' }).success).toBe(false);
  });

  it('rejects unknown settings keys', () => {
    const settings = { ...company.settings, allowEverything: true };
    expect(companyDocSchema.safeParse({ ...company, settings }).success).toBe(false);
  });

  it('employee switches (D-135): optional and partial, booleans only, no other keys', () => {
    const withEmployees = (employees: unknown) =>
      companyDocSchema.safeParse({ ...company, settings: { ...company.settings, employees } })
        .success;
    expect(companyDocSchema.safeParse(company).success).toBe(true);
    expect(withEmployees({})).toBe(true);
    expect(withEmployees({ editItems: true })).toBe(true);
    expect(
      withEmployees({
        addItems: false,
        editItems: true,
        setStockLevels: false,
        addCustomFields: false,
        receiveDeliveries: false,
      }),
    ).toBe(true);
    expect(withEmployees({ editItems: 'yes' })).toBe(false);
    expect(withEmployees({ archiveItems: true })).toBe(false);
    expect(withEmployees({ manageMembers: true })).toBe(false);
  });
});

describe('subscriptionDocSchema', () => {
  it('rejects unknown statuses', () => {
    expect(subscriptionDocSchema.safeParse({ ...subscription, status: 'free' }).success).toBe(
      false,
    );
  });
});

describe('auditEntryDocSchema', () => {
  it('rejects malformed actions and unbounded metadata', () => {
    expect(auditEntryDocSchema.safeParse({ ...audit, action: 'DROP TABLE' }).success).toBe(false);
    expect(auditEntryDocSchema.safeParse({ ...audit, metadata: { doc: { a: 1 } } }).success).toBe(
      false,
    );
  });
});

describe('platformConfigDocSchema (fail closed, D-031)', () => {
  it.each(['trialDays', 'maxCompaniesPerUser', 'defaultUnits', 'defaultTimezone'] as const)(
    'rejects a config without %s',
    (key) => {
      const withoutKey = Object.fromEntries(Object.entries(config).filter(([k]) => k !== key));
      expect(platformConfigDocSchema.safeParse(withoutKey).success).toBe(false);
    },
  );

  it('rejects out-of-range values', () => {
    expect(platformConfigDocSchema.safeParse({ ...config, trialDays: 0 }).success).toBe(false);
    expect(platformConfigDocSchema.safeParse({ ...config, maxCompaniesPerUser: 0 }).success).toBe(
      false,
    );
  });
});

describe('parsePlatformConfigData: how the server reads the config (D-169)', () => {
  const flagsOf = (data: unknown) => {
    const parsed = parsePlatformConfigData(data);
    if (!parsed.success) throw new Error('expected the config to parse');
    return parsed.data.featureFlags;
  };

  it('keeps boolean flags as they are', () => {
    expect(
      flagsOf({ ...config, featureFlags: { companyCreation: true, siteForms: false } }),
    ).toEqual({ companyCreation: true, siteForms: false });
  });

  it('a string (or any non-boolean) flag is dropped, and the rest of the config still reads', () => {
    expect(
      flagsOf({ ...config, featureFlags: { companyCreation: 'true', count: 1, siteForms: true } }),
    ).toEqual({ siteForms: true });
  });

  it('a featureFlags that is not a map reads as no flags', () => {
    expect(flagsOf({ ...config, featureFlags: 'on' })).toEqual({});
    expect(flagsOf({ ...config, featureFlags: [true] })).toEqual({});
  });

  it('a top-level field the schema does not know is dropped, never fatal', () => {
    const parsed = parsePlatformConfigData({ ...config, companyCreation: true, extra: 'x' });
    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty('companyCreation');
    expect(parsed.data && featureFlagOn(parsed.data, 'companyCreation')).toBe(false);
  });

  it('the stored-document schema itself stays strict (seed and registry)', () => {
    expect(platformConfigDocSchema.safeParse({ ...config, companyCreation: true }).success).toBe(
      false,
    );
    expect(
      platformConfigDocSchema.safeParse({ ...config, featureFlags: { companyCreation: 'true' } })
        .success,
    ).toBe(false);
  });

  it('a missing or malformed required value still fails closed (D-031)', () => {
    expect(parsePlatformConfigData(undefined).success).toBe(false);
    expect(parsePlatformConfigData({ ...config, trialDays: 'thirty' }).success).toBe(false);
    const withoutTrialDays = Object.fromEntries(
      Object.entries(config).filter(([key]) => key !== 'trialDays'),
    );
    expect(parsePlatformConfigData(withoutTrialDays).success).toBe(false);
  });

  it('featureFlagOn is true only for exactly true', () => {
    expect(featureFlagOn({ featureFlags: { a: true } }, 'a')).toBe(true);
    expect(featureFlagOn({ featureFlags: { a: false } }, 'a')).toBe(false);
    expect(featureFlagOn({}, 'a')).toBe(false);
  });
});

describe('createCompanyInputSchema (D-034, D-035)', () => {
  const valid = { name: ' Acme  Signs ', timezone: 'America/Toronto', requestId: REQUEST_ID };

  it('accepts name, timezone, and requestId, normalizing the name', () => {
    expect(createCompanyInputSchema.parse(valid)).toEqual({ ...valid, name: 'Acme Signs' });
  });

  it.each([
    ['uid', { uid: 'mallory' }],
    ['role', { role: 'manager' }],
    ['planId', { planId: 'pro' }],
    ['status', { status: 'active' }],
    ['trialEndsAt', { trialEndsAt: '2099-01-01' }],
    ['companyId', { companyId: '0123456789abcdef0123456789abcdef' }],
    ['units', { units: [{ label: 'roll', precision: 0 }] }],
  ])('rejects client-supplied %s', (_label, extra) => {
    expect(createCompanyInputSchema.safeParse({ ...valid, ...extra }).success).toBe(false);
  });

  it('rejects a non-UUID requestId, a bad timezone, and a too-short name', () => {
    expect(createCompanyInputSchema.safeParse({ ...valid, requestId: 'abc' }).success).toBe(false);
    expect(createCompanyInputSchema.safeParse({ ...valid, timezone: 'Nowhere' }).success).toBe(
      false,
    );
    expect(createCompanyInputSchema.safeParse({ ...valid, name: 'A' }).success).toBe(false);
  });
});
