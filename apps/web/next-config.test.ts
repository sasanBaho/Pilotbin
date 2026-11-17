import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD } from 'next/constants';
import { afterEach, describe, expect, it, vi } from 'vitest';

import nextConfig, { devAllowedOrigins } from './next.config';

/** DEV_ALLOWED_ORIGINS reaches the dev server only; builds and the static export never change. */
const BASE = {
  output: 'export',
  trailingSlash: true,
  transpilePackages: ['@pilotbin/shared'],
  reactStrictMode: true,
  experimental: {
    agentUpgrade: 'security',
  },
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('next.config', () => {
  it('without the variable, every phase gets the base config', () => {
    vi.stubEnv('DEV_ALLOWED_ORIGINS', undefined);
    expect(nextConfig(PHASE_DEVELOPMENT_SERVER)).toEqual(BASE);
    expect(nextConfig(PHASE_PRODUCTION_BUILD)).toEqual(BASE);
  });

  it('the dev server gets the listed hosts', () => {
    vi.stubEnv('DEV_ALLOWED_ORIGINS', 'phone.test, tablet.test');
    expect(nextConfig(PHASE_DEVELOPMENT_SERVER)).toEqual({
      ...BASE,
      allowedDevOrigins: ['phone.test', 'tablet.test'],
    });
  });

  it('a build ignores the variable, even when it is set', () => {
    vi.stubEnv('DEV_ALLOWED_ORIGINS', 'phone.test');
    expect(nextConfig(PHASE_PRODUCTION_BUILD)).toEqual(BASE);
  });

  it('parses a comma-separated list: trimmed, empty entries dropped', () => {
    expect(devAllowedOrigins(' a.test ,, b.test ,')).toEqual(['a.test', 'b.test']);
    expect(devAllowedOrigins('')).toEqual([]);
    expect(devAllowedOrigins(' , ')).toEqual([]);
    expect(devAllowedOrigins(undefined)).toEqual([]);
  });

  it('an empty variable leaves the dev server on the base config', () => {
    vi.stubEnv('DEV_ALLOWED_ORIGINS', '');
    expect(nextConfig(PHASE_DEVELOPMENT_SERVER)).toEqual(BASE);
  });
});
