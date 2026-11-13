// Copies the in-app scanner's QR reader (zxing-wasm's reader build, D-179 §9) into public/vendor,
// named by its version, so the app serves it itself and never fetches it from a CDN. Run before
// `next dev` and `next build` (package.json); public/vendor is not committed.
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const WEB = new URL('..', import.meta.url).pathname;
const PACKAGE = join(WEB, 'node_modules', 'zxing-wasm');
const { version } = JSON.parse(readFileSync(join(PACKAGE, 'package.json'), 'utf8')) as {
  version: string;
};
const target = join(WEB, 'public', 'vendor');
mkdirSync(target, { recursive: true });
// One version at a time: an old file left behind would only waste space in the build.
for (const name of readdirSync(target)) {
  if (name.startsWith('zxing_reader-')) rmSync(join(target, name));
}
copyFileSync(
  join(PACKAGE, 'dist', 'reader', 'zxing_reader.wasm'),
  join(target, `zxing_reader-${version}.wasm`),
);
console.log(`copy-scanner-wasm: public/vendor/zxing_reader-${version}.wasm`);
