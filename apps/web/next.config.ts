import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // packages/shared ships TypeScript source; Next compiles it.
  transpilePackages: ['@pilotbin/shared'],
  reactStrictMode: true,
};

export default nextConfig;
