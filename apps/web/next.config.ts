import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';

const baseConfig: NextConfig = {
  // Every build is a static export (D-010, D-042): what passes CI is what Capacitor can package.
  // Consequence: no middleware, route handlers, Server Actions, or image optimizer, and
  // next.config headers()/redirects() do not apply; host config (firebase.json `hosting`, D-141) carries those.
  output: 'export',
  // Pages export as dir/index.html, which plain static hosts serve without rewrites.
  trailingSlash: true,
  // packages/shared ships TypeScript source; Next compiles it.
  transpilePackages: ['@pilotbin/shared'],
  reactStrictMode: true,
  experimental: {
    agentUpgrade: 'security',
  },
};

/** `DEV_ALLOWED_ORIGINS` ("host-a, host-b"): trimmed, empty entries dropped. */
export function devAllowedOrigins(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

/**
 * The dev server only: hosts other than localhost (a phone on the local network) that may load
 * its development resources, from DEV_ALLOWED_ORIGINS in the shell or apps/web/.env.local. Unset,
 * and for every build, the config is exactly the base above.
 */
export default function nextConfig(phase: string): NextConfig {
  const origins = devAllowedOrigins(process.env['DEV_ALLOWED_ORIGINS']);
  if (phase !== PHASE_DEVELOPMENT_SERVER || origins.length === 0) return baseConfig;
  return { ...baseConfig, allowedDevOrigins: origins };
}
