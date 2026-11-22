import { describe, expect, it } from 'vitest';

import { rateLimitSubject, RATE_LIMIT_COUNTER_ID_PATTERN } from '../entitlement/rate-limits';
import { parsePlatformConfigData } from './documents';
import {
  formatPhone,
  normalizeCanadianPhone,
  planHasSms,
  SMS_CONSENT_VERSION,
  smsAvailable,
  smsConsentText,
} from './sms';

describe('texts (D-180 §12)', () => {
  it('Canadian numbers only, however typed', () => {
    for (const typed of ['416 555 0123', '(416) 555-0123', '+1 416-555-0123', '14165550123']) {
      expect(normalizeCanadianPhone(typed), typed).toBe('+14165550123');
    }
    for (const bad of [
      '212 555 0123', // New York
      '800 555 0123', // toll-free
      '416 155 0123', // exchange can't start with 1
      '+44 20 7946 0958',
      '416555012',
      '416-555-0123 ext 4',
      'x'.repeat(40),
    ]) {
      expect(normalizeCanadianPhone(bad), bad).toBeNull();
    }
  });

  it('the consent words carry the number as shown', () => {
    expect(formatPhone('+14165550123')).toBe('+1 416 555 0123');
    // D-202: the version shown now; the older one stays readable for the records made with it.
    expect(SMS_CONSENT_VERSION).toBe('sms-2026-11-22');
    expect(smsConsentText(SMS_CONSENT_VERSION, '+14165550123')).toBe(
      'Text me Pilotbin low-stock alerts (item name and quantity left) at +1 416 555 0123. Up to 10 texts a day. Message and data rates may apply. Reply HELP for help, STOP to stop. Consent is not required to use Pilotbin.',
    );
    expect(smsConsentText('sms-2026-11-10', '+14165550123')).toMatch(
      /^Text me Pilotbin low-stock alerts at \+1 416 555 0123\. .*Reply STOP to stop, HELP for help\.$/,
    );
  });

  it('on only with the flag and a sending number; Premium by its plan feature', () => {
    expect(
      smsAvailable({ featureFlags: { smsAlerts: true }, sms: { fromNumber: '+18885550100' } }),
    ).toBe(true);
    expect(smsAvailable({ featureFlags: { smsAlerts: true } })).toBe(false);
    expect(
      smsAvailable({ featureFlags: { smsAlerts: false }, sms: { fromNumber: '+18885550100' } }),
    ).toBe(false);
    expect(smsAvailable({ sms: { fromNumber: '+18885550100' } })).toBe(false);
    expect(planHasSms({ features: { smsAlerts: true } })).toBe(true);
    expect(planHasSms({ features: {} })).toBe(false);
  });

  it('a malformed sms block is dropped, never fatal to the config', () => {
    const base = {
      trialDays: 30,
      repeatTrialDays: 0,
      maxCompaniesPerUser: 3,
      defaultUnits: [{ label: 'each', precision: 0 }],
      defaultTimezone: 'America/Toronto',
      rateLimits: {
        writesPerMinutePerUser: 60,
        companyCreationsPerHourPerUser: 5,
        invitesPerDayPerCompany: 20,
      },
      inviteExpiryDays: 7,
      recentSignInMinutes: 5,
      trialBannerDays: 7,
      updatedAt: { toMillis: () => 0, seconds: 0, nanoseconds: 0 },
      updatedBy: 't',
    };
    const parsed = parsePlatformConfigData({ ...base, sms: { fromNumber: '+14165550123' } });
    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty('sms');
  });

  it('the per-number counter is a hash, never the number', () => {
    const hash = 'a'.repeat(64);
    expect(rateLimitSubject('phone', hash)).toBe(`p:${hash}`);
    expect(() => rateLimitSubject('phone', '+14165550123')).toThrow();
    expect(RATE_LIMIT_COUNTER_ID_PATTERN.test(`smsVerificationsPerDayPerPhone:p:${hash}:1`)).toBe(
      true,
    );
    expect(
      RATE_LIMIT_COUNTER_ID_PATTERN.test(`smsAlertsPer30DaysPerCompany:c:${'b'.repeat(32)}:1`),
    ).toBe(true);
  });
});
