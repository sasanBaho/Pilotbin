import { createHash } from 'node:crypto';

import { INVITE_TOKEN_PATTERN } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import { generateInviteToken, hashInviteToken, inviteTokenMatches } from './invite-token';

describe('invite tokens (D-067)', () => {
  it('are 256-bit base64url strings, different every time', () => {
    const tokens = new Set(Array.from({ length: 200 }, () => generateInviteToken()));
    expect(tokens.size).toBe(200);
    for (const token of tokens) {
      expect(token).toMatch(INVITE_TOKEN_PATTERN);
      expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    }
  });

  it('are stored as SHA-256 hex of the UTF-8 token', () => {
    const token = generateInviteToken();
    expect(hashInviteToken(token)).toBe(createHash('sha256').update(token).digest('hex'));
    expect(hashInviteToken(token)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('match only the exact token', () => {
    const token = generateInviteToken();
    const stored = hashInviteToken(token);
    expect(inviteTokenMatches(token, stored)).toBe(true);
    const flipped = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    expect(inviteTokenMatches(flipped, stored)).toBe(false);
    expect(inviteTokenMatches(generateInviteToken(), stored)).toBe(false);
  });

  it('never match when there is no invite, or the stored hash is not a hash', () => {
    const token = generateInviteToken();
    expect(inviteTokenMatches(token, undefined)).toBe(false);
    expect(inviteTokenMatches(token, token)).toBe(false);
    expect(inviteTokenMatches(token, '')).toBe(false);
    expect(inviteTokenMatches(token, hashInviteToken(token).toUpperCase())).toBe(false);
  });
});
