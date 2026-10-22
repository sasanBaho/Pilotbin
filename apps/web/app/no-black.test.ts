// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * No pure black anywhere in the web app (D-078): text is at most #1E2530, and shadows and the
 * modal backdrop are navy-tinted. Fails on #000 / #000000, rgb(0 0 0) in any spelling, the CSS
 * keyword black, and Tailwind's *-black utilities, in every source and style file (comments
 * aside: they may say the word).
 */
const ROOT = new URL('..', import.meta.url).pathname;
const DIRS = ['app', 'components', 'features', 'lib'];
const SELF = 'app/no-black.test.ts';

const PATTERNS: Array<[string, RegExp]> = [
  ['#000', /#000(?:000)?(?:ff)?\b/i],
  ['rgb(0 0 0)', /rgba?\(\s*0\s*[, ]\s*0\s*[, ]\s*0\b/i],
  ['the black keyword or a *-black utility', /(?:^|[\s"'`:;(])(?:[a-z:-]+-)?black\b/i],
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(tsx?|css)$/.test(name) ? [path] : [];
  });
}

/** Source without comments, so prose may mention the word. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

export function blackUses(text: string): string[] {
  const body = code(text);
  return PATTERNS.filter(([, re]) => re.test(body)).map(([label]) => label);
}

describe('no pure black in the web app (D-078)', () => {
  const sources = DIRS.flatMap((dir) => files(join(ROOT, dir)))
    .map((path) => relative(ROOT, path))
    .filter((path) => path !== SELF);

  it('scans the whole app', () => {
    expect(sources.length).toBeGreaterThan(50);
    expect(sources).toContain('app/globals.css');
  });

  it('finds none', () => {
    const found = sources.flatMap((path) =>
      blackUses(readFileSync(join(ROOT, path), 'utf8')).map((label) => `${path}: ${label}`),
    );
    expect(found).toEqual([]);
  });

  it.each([
    ['color: #000;', true],
    ['color: #000000;', true],
    ['box-shadow: 0 0 2px rgb(0 0 0 / 0.2);', true],
    ['rgba(0,0,0,0.5)', true],
    ['color: black;', true],
    ['className="text-black"', true],
    ["'backdrop:bg-black/60'", true],
    ['color: #0001aa;', false],
    ['/* never black */ color: #1e2530;', false],
    ['className="text-fg"', false],
    ['const label = "Blacksmith tongs";', false],
  ])('detects %s → %s', (text, expected) => {
    expect(blackUses(text).length > 0).toBe(expected);
  });
});
