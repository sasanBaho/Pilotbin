import { TRIAL_CLAIM_ID_PATTERN } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import { normalizeEmailForTrial, trialClaimIds } from './trial-claims';

const KEY = 'unit-test-trial-claim-key-0123456789abcdef';

describe('normalizeEmailForTrial (D-057)', () => {
  it.each([
    ['Ada@Example.com', 'ada@example.com'],
    ['  ada@example.com ', 'ada@example.com'],
    ['ada+shop@example.com', 'ada@example.com'],
    ['ada+a+b@example.com', 'ada@example.com'],
    ['a.d.a@example.com', 'a.d.a@example.com'],
    ['A.Da+x@Gmail.com', 'ada@gmail.com'],
    ['a.d.a@googlemail.com', 'ada@gmail.com'],
    ['ada+x@outlook.com', 'ada@outlook.com'],
    ['ａｄａ@example.com', 'ada@example.com'],
    ['+ada@example.com', '+ada@example.com'],
  ])('%s → %s', (input, expected) => {
    expect(normalizeEmailForTrial(input)).toBe(expected);
  });

  it.each(['no-at-sign', '@example.com', 'ada@'])('rejects %s', (input) => {
    expect(() => normalizeEmailForTrial(input)).toThrow();
  });
});

describe('trialClaimIds', () => {
  const ids = trialClaimIds(KEY, 'Ada.Lovelace+shop@gmail.com', 'uid-ada');

  it('produces two valid, different, prefixed IDs', () => {
    expect(ids.email).toMatch(TRIAL_CLAIM_ID_PATTERN);
    expect(ids.uid).toMatch(TRIAL_CLAIM_ID_PATTERN);
    expect(ids.email.startsWith('v1_e_')).toBe(true);
    expect(ids.uid.startsWith('v1_u_')).toBe(true);
  });

  it('never contains the email or uid', () => {
    for (const fragment of ['ada', 'lovelace', 'gmail', 'uid-ada', 'shop']) {
      expect(`${ids.email}${ids.uid}`).not.toContain(fragment);
    }
  });

  it('maps every alias of the same inbox to one email claim', () => {
    for (const alias of [
      'adalovelace@gmail.com',
      'ADA.LOVELACE@googlemail.com',
      'a.d.a.lovelace+x@gmail.com',
    ]) {
      expect(trialClaimIds(KEY, alias, 'other').email).toBe(ids.email);
    }
  });

  it('keeps different inboxes and different uids apart', () => {
    expect(trialClaimIds(KEY, 'ada.lovelace@example.com', 'uid-ada').email).not.toBe(ids.email);
    expect(trialClaimIds(KEY, 'grace@gmail.com', 'uid-grace').uid).not.toBe(ids.uid);
  });

  it('depends on the key (no key, no link back to the address)', () => {
    const other = trialClaimIds(`${KEY}-rotated`, 'Ada.Lovelace+shop@gmail.com', 'uid-ada');
    expect(other.email).not.toBe(ids.email);
    expect(other.uid).not.toBe(ids.uid);
  });

  it('separates the email and uid namespaces', () => {
    // A uid that looks like the normalized email must not produce the email claim's hash.
    const crafted = trialClaimIds(KEY, 'x@example.com', 'adalovelace@gmail.com');
    expect(crafted.uid.slice(5)).not.toBe(ids.email.slice(5));
  });
});
