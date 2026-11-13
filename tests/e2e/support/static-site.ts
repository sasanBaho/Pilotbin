import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';

import { REPO_ROOT } from '../../support/emulators';

const OUT = join(REPO_ROOT, 'apps/web/out');
/** The marketing site's local build (scripts/run-e2e.mjs builds it for the test emulators). */
export const SITE_DIST = join(REPO_ROOT, 'apps/site/dist');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  // The scanner's QR reader (D-179 §9): compiled as it streams only with this type.
  '.wasm': 'application/wasm',
};

/**
 * Serves the static export (apps/web/out, built by scripts/run-e2e.mjs) on 127.0.0.1 and an
 * ephemeral port, the way a plain static host would: `/path/` → `/path/index.html`, no rewrites,
 * 404 for anything else. `root` and `headers` serve another build (the marketing site, with the
 * headers of its Hosting config).
 */
export async function serveStaticSite(
  root: string = OUT,
  headers: Record<string, string> = {},
): Promise<{ url: string; close: () => Promise<void> }> {
  if (!existsSync(join(root, 'index.html'))) {
    throw new Error(`${root} is missing: run the journeys with \`pnpm test:e2e\`.`);
  }
  const server: Server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    let file = normalize(join(root, path));
    if (!file.startsWith(root)) {
      res.writeHead(400).end();
      return;
    }
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!existsSync(file)) {
      res.writeHead(404).end('Not found');
      return;
    }
    res.writeHead(200, {
      ...headers,
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
    });
    createReadStream(file).pipe(res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}
