import { describe, expect, it } from 'vitest';

import { SHARED_CONTRACT_VERSION } from '../constants/index';
import { PING_ECHO_MAX_LENGTH, pingInputSchema, pingResultSchema } from '../schemas/ping';
import { buildPong } from './ping';

describe('buildPong', () => {
  it('returns pong with the shared contract version', () => {
    expect(buildPong({})).toEqual({
      message: 'pong',
      echo: null,
      sharedVersion: SHARED_CONTRACT_VERSION,
    });
  });

  it('echoes NFKC-normalized text', () => {
    // U+FF21 (fullwidth A) normalizes to "A"
    expect(buildPong({ echo: 'Ａbc' }).echo).toBe('Abc');
  });

  it('treats an empty echo as absent', () => {
    expect(buildPong({ echo: '' }).echo).toBeNull();
  });

  it('produces output that satisfies the result schema', () => {
    expect(pingResultSchema.safeParse(buildPong({ echo: 'hi' })).success).toBe(true);
  });
});

describe('pingInputSchema', () => {
  it('trims echo', () => {
    expect(pingInputSchema.parse({ echo: '  hi  ' })).toEqual({ echo: 'hi' });
  });

  it('rejects unknown keys', () => {
    expect(pingInputSchema.safeParse({ echo: 'hi', role: 'manager' }).success).toBe(false);
  });

  it('rejects echo over the max length', () => {
    expect(pingInputSchema.safeParse({ echo: 'x'.repeat(PING_ECHO_MAX_LENGTH + 1) }).success).toBe(
      false,
    );
  });

  it('rejects non-string echo', () => {
    expect(pingInputSchema.safeParse({ echo: 42 }).success).toBe(false);
  });
});
