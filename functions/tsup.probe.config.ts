import { defineConfig } from 'tsup';

import pkg from './package.json' with { type: 'json' };

/**
 * TEST-ONLY probe bundle (D-032). Output goes to tests/probe-functions, outside this deployed
 * directory, and only firebase.test.json (used by `pnpm test:emulators`) loads it.
 */
export default defineConfig({
  entry: { index: 'src/testing/probe-entry.ts' },
  outDir: '../tests/probe-functions/lib',
  format: ['cjs'],
  platform: 'node',
  target: 'node22',
  clean: true,
  sourcemap: false,
  splitting: false,
  dts: false,
  external: Object.keys(pkg.dependencies),
  noExternal: [/^@pilotbin\//, 'zod'],
});
