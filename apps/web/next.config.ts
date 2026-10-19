import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Every build is a static export (D-010, D-042): what passes CI is what Capacitor can package.
  // Consequence: no middleware, route handlers, Server Actions, or image optimizer, and
  // next.config headers()/redirects() do not apply; host config (vercel.json) carries those.
  output: 'export',
  // Pages export as dir/index.html, which plain static hosts serve without rewrites.
  trailingSlash: true,
  // packages/shared ships TypeScript source; Next compiles it.
  transpilePackages: ['@pilotbin/shared'],
  reactStrictMode: true,
};

export default nextConfig;
