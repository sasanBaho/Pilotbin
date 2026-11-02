// What scripts/check-hosting-build.mjs checks before a Firebase Hosting deploy (D-141), as pure
// functions so tests/integration/hosting-build.test.ts can pin them without a build.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Every .js and .html file under `dir`, read and joined: the text a browser could receive. */
export function readSite(dir) {
  const files = [];
  const walk = (current) => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(js|html)$/.test(entry)) files.push(path);
    }
  };
  walk(dir);
  return files.map((file) => readFileSync(file, 'utf8')).join('\n');
}

/**
 * Why a built site must not go to `target`, or [] when it may. `projects` is every project ID in
 * .firebaserc. The build must be for the target alone (no demo, emulator or other cloud project:
 * an emulator build from apps/web/.env.local would deploy a site that cannot reach any data), and
 * must hold no App Check debug path (D-095), the same checks run-e2e.mjs makes on its builds.
 */
export function siteProblems(site, target, projects) {
  const problems = [];
  if (target.startsWith('demo-')) problems.push(`"${target}" is a demo project; it has no Hosting`);
  if (!site.includes(target)) {
    problems.push(`the build has no ${target} config: it was built for another project`);
  }
  for (const project of new Set(projects)) {
    if (project !== target && site.includes(project)) {
      problems.push(`the build mentions "${project}", not only ${target}`);
    }
  }
  if (/FIREBASE_APPCHECK_DEBUG_TOKEN\s*=(?!=)/.test(site)) {
    problems.push('the build assigns FIREBASE_APPCHECK_DEBUG_TOKEN (D-095)');
  }
  if (/only for cloud-dev mode|only allowed for pilotbin-dev|debug token is malformed/.test(site)) {
    problems.push('the build contains the development-only debug-token guard (D-095)');
  }
  return problems;
}

/** Problems with the export directory itself, before its contents are read. */
export function outDirProblems(outDir) {
  return existsSync(join(outDir, 'index.html'))
    ? []
    : [`${outDir}/index.html is missing: build the web app first`];
}
