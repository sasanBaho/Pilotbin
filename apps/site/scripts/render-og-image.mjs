#!/usr/bin/env node
/* global document -- the page.evaluate callbacks run in the browser */
// Renders apps/site/public/og-image.png (1200×630, light) from the home view's hero: the logo, the
// headline and the dashboard mock (docs/design/marketing-site.md §7). Rerun it when the hero
// changes, so the share image matches the page. Needs a local build and Google Chrome:
//
//   pnpm --filter @pilotbin/site build && node apps/site/scripts/render-og-image.mjs
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';

const SITE = new URL('../', import.meta.url).pathname;
const DIST = join(SITE, 'dist');
// Playwright is the E2E suite's (tests/), not a dependency of the site.
const { chromium } = createRequire(join(SITE, '../../tests/package.json'))('playwright-core');

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
};
const server = createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  const file = join(DIST, path === '/' ? 'index.html' : path);
  if (!file.startsWith(DIST) || !existsSync(file)) return void res.writeHead(404).end();
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 630 },
    colorScheme: 'light',
  });
  await page.goto(`http://127.0.0.1:${String(port)}/#home`);
  await page.evaluate(() => document.fonts.ready);
  // The composition: the header's logo, the headline on the left, the dashboard on the right.
  await page.addStyleTag({
    content: `
      .skip, .site-head .nav, .menu-btn, .hero-side, .hero .lede, .hero .tag, .hero-note,
      .dash-cap { display: none !important; }
      body { overflow: hidden; }
      .og { display: grid; grid-template-columns: 470px 620px; gap: 40px; align-items: center;
        height: 566px; padding: 0 0 0 56px; }
      .og h1 { font-size: 60px; max-width: none; }
      .hero { padding: 0 !important; }
      .og .dash { zoom: .72; width: 860px; }
    `,
  });
  await page.evaluate(() => {
    const h1 = document.querySelector('.hero h1');
    const dash = document.querySelector('.dash');
    const main = document.querySelector('[data-view="home"] main');
    if (!h1 || !dash || !main) throw new Error('the hero has changed: update this script');
    const hero = document.createElement('section');
    hero.className = 'hero hero-mgr';
    const og = document.createElement('div');
    og.className = 'og';
    og.append(h1, dash);
    hero.append(og);
    main.replaceChildren(hero);
  });
  await page.screenshot({ path: join(SITE, 'public/og-image.png'), type: 'png' });
  console.log('render-og-image: wrote apps/site/public/og-image.png (1200×630)');
} finally {
  await browser.close();
  server.close();
}
