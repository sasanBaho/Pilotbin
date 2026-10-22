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

const UTILITY =
  /(?:^|[\s"'`:])(?:bg|text|border|fill|stroke|from|to|via|ring|outline|decoration|shadow|divide|placeholder|caret|accent)-black\b/i;

/** [label, pattern, applies to stylesheets only]. */
const PATTERNS: Array<[string, RegExp, boolean]> = [
  ['#000', /#000(?:000)?(?:ff)?\b/i, false],
  ['rgb(0 0 0)', /rgba?\(\s*0\s*[, ]\s*0\s*[, ]\s*0\b/i, false],
  ['a *-black utility', UTILITY, false],
  // Colour values written as strings in code: a literal that is just the word ('black',
  // "black"), a declaration ("color: black", "fill:black") or a shorthand ending in it
  // ("1px solid black"). A product name such as "Black ink 700 ml" is none of these.
  ['a quoted black colour value', /(['"`])\s*black\s*\1/i, false],
  ['a black declaration in a string', /[a-z-]+\s*:\s*black\b/i, false],
  [
    'a black shorthand in a string',
    /\b(?:solid|dashed|dotted|double|groove|ridge|inset|outset)\s+black\b/i,
    false,
  ],
  // In a stylesheet the bare word can only be the colour; in code it may be product text
  // ("Black ink"), so code is checked for utilities only.
  ['the black keyword', /(?:^|[\s:,(])black\b/i, true],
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

export function blackUses(text: string, stylesheet = false): string[] {
  const body = code(text);
  return PATTERNS.filter(([, re, cssOnly]) => (stylesheet || !cssOnly) && re.test(body)).map(
    ([label]) => label,
  );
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
      blackUses(readFileSync(join(ROOT, path), 'utf8'), path.endsWith('.css')).map(
        (label) => `${path}: ${label}`,
      ),
    );
    expect(found).toEqual([]);
  });

  it.each([
    ['color: #000;', true, true],
    ['color: #000000;', true, true],
    ['box-shadow: 0 0 2px rgb(0 0 0 / 0.2);', true, true],
    ['rgba(0,0,0,0.5)', false, true],
    ['color: black;', true, true],
    ['border: 1px solid black;', true, true],
    ['className="text-black"', false, true],
    ["'backdrop:bg-black/60'", false, true],
    ['className="hover:border-black"', false, true],
    ['color: #0001aa;', true, false],
    ['/* never black */ color: #1e2530;', true, false],
    ['className="text-fg"', false, false],
    ["name: 'Black ink 700 ml', nameLower: 'black ink 700 ml'", false, false],
    ["style={{ color: 'black' }}", false, true],
    ['fill="black"', false, true],
    ['stroke={`black`}', false, true],
    ["const style = { border: '1px solid black' };", false, true],
    ["el.style.cssText = 'color:black';", false, true],
    ["const label = 'Black';", false, true],
    ["expect(name).toBe('Black ink');", false, false],
    ['const label = "Blacksmith tongs";', false, false],
  ])('detects %s (stylesheet: %s) → %s', (text, stylesheet, expected) => {
    expect(blackUses(text, stylesheet).length > 0).toBe(expected);
  });
});
