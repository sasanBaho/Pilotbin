import { defineConfig } from 'tsup';

import pkg from './package.json' with { type: 'json' };

/**
 * `functions/` is deployed as-is and Cloud Build runs `npm install` on its package.json, which
 * cannot resolve `workspace:*`. So @pilotbin/shared is not a package dependency: it resolves via
 * tsconfig `paths` and is inlined here (zod with it). Only runtime dependencies stay external.
 */
export default defineConfig({
  entry: { index: 'src/index.ts' },
  outDir: 'lib',
  format: ['cjs'],
  platform: 'node',
  target: 'node22',
  clean: true,
  sourcemap: true,
  splitting: false,
  dts: false,
  external: Object.keys(pkg.dependencies),
  noExternal: [/^@pilotbin\//, 'zod'],
});
