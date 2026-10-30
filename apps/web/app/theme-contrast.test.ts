// @vitest-environment node
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

/**
 * The Dusk tokens (D-078) in both themes: every pair the UI uses meets WCAG contrast (4.5:1
 * for text, 3:1 for large text, icons, control edges and the focus ring), and no text colour is
 * darker than #1E2530. Values are read from globals.css itself, so a changed token is checked.
 */
const css = readFileSync(new URL('./globals.css', import.meta.url), 'utf8');

function tokens(block: string): Record<string, string> {
  return Object.fromEntries(
    [...block.matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map((m) => [
      m[1] ?? '',
      (m[2] ?? '').toLowerCase(),
    ]),
  );
}

const themeBlock = css.slice(
  css.indexOf('@theme {'),
  css.indexOf('\n}\n', css.indexOf('@theme {')),
);
const rootBlock = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')));
const darkStart = css.indexOf('@media (prefers-color-scheme: dark)');
const darkBlock = css.slice(darkStart, css.indexOf('\n}\n', darkStart));

const LIGHT = { ...tokens(themeBlock), ...tokens(rootBlock) };
const DARK = { ...LIGHT, ...tokens(darkBlock) };
const THEMES = { light: LIGHT, dark: DARK } as const;

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT = 4.5;
const LARGE = 3;

/** HSL saturation (0–1) of a #rrggbb colour: low for greys and slates, high for reds and oranges. */
function saturation(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const light = (max + min) / 2;
  if (max === min) return 0;
  return (max - min) / (1 - Math.abs(2 * light - 1));
}

/** The navigation's sections and the dashboard's box accents, each with its own hue (D-118). */
const SECTION_HUES = ['home', 'items', 'catalog', 'activity', 'members', 'settings'];
const BOX_ACCENTS = ['active', 'low', 'out', 'confirm', 'requests', 'indigo'];

/** HSL hue (0–360) of a #rrggbb colour. */
function hue(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

/** [foreground token, background token, minimum]. */
const PAIRS: Array<[string, string, number]> = [
  ['fg', 'bg', TEXT],
  ['fg', 'surface', TEXT],
  ['fg', 'surface-sunken', TEXT],
  ['fg-muted', 'bg', TEXT],
  ['fg-muted', 'surface', TEXT],
  ['fg-muted', 'surface-sunken', TEXT],
  ['link', 'bg', TEXT],
  ['link', 'surface', TEXT],
  ['on-primary', 'primary', TEXT],
  ['on-primary', 'primary-hover', TEXT],
  ['tint-fg', 'tint', TEXT],
  ['accent-tint-fg', 'accent-tint', TEXT],
  ['on-attention', 'attention', TEXT],
  ['on-attention', 'attention-hover', TEXT],
  ['attention-tint-fg', 'attention-tint', TEXT],
  // The add and create buttons (D-124): ink on teal, and on its hover.
  ['on-go', 'go', TEXT],
  ['on-go', 'go-hover', TEXT],
  ['low-fg', 'low-bg', TEXT],
  ['out-fg', 'out-bg', TEXT],
  ['on-navy', 'navy', TEXT],
  ['on-navy-muted', 'navy', TEXT],
  ['danger', 'surface', TEXT],
  ['danger-fg', 'danger-bg', TEXT],
  ['success-fg', 'success-bg', TEXT],
  ['warning-fg', 'warning-bg', TEXT],
  ['info-fg', 'info-bg', TEXT],
  ['disabled-fg', 'disabled-bg', TEXT],
  ['fg-muted', 'disabled-bg', TEXT],
  // Icons and control edges (WCAG 1.4.11).
  ['low-icon', 'low-bg', LARGE],
  ['brand-tile-fg', 'brand-tile', LARGE],
  ['control-border', 'surface', LARGE],
  ['control-border', 'bg', LARGE],
  ['primary', 'surface', LARGE],
  // The bell's badge on the navy header (D-118): its edge against the header.
  ['attention', 'navy', LARGE],
  // Section tiles (D-118): the icon on its chip and on the sidebar; the current page's filled
  // chip and its edge bar on the sidebar, and the icon on the filled chip.
  ...SECTION_HUES.flatMap((s): Array<[string, string, number]> => [
    [`tile-${s}-fg`, `tile-${s}`, LARGE],
    [`tile-${s}-fg`, 'surface', LARGE],
    [`tile-${s}-strong`, 'surface', LARGE],
    ['on-tile-strong', `tile-${s}-strong`, LARGE],
  ]),
  // Dashboard accents (D-118): text on the tint, and its icon and 2 px edge.
  ...BOX_ACCENTS.flatMap((a): Array<[string, string, number]> => [
    [`box-${a}-fg`, `box-${a}-bg`, TEXT],
    [`box-${a}-icon`, `box-${a}-bg`, LARGE],
    [`box-${a}-border`, `box-${a}-bg`, LARGE],
  ]),
];

/** Surfaces a focused control can sit on; one ring of the two-tone focus ring must show. */
const FOCUS_SURFACES = ['bg', 'surface', 'surface-sunken', 'navy'];

/** Tokens used as text colours: none may be darker than #1E2530 (about 88% black). */
const TEXT_TOKENS = [
  ...new Set(PAIRS.filter(([, , min]) => min === TEXT).map(([fg]) => fg)),
  'tile-items-fg',
];
const INK = '#1e2530';

describe.each(Object.entries(THEMES))('%s theme', (_name, theme) => {
  it('defines every token it is checked with', () => {
    const missing = PAIRS.flat()
      .filter((t): t is string => typeof t === 'string')
      .filter((t) => theme[t] === undefined);
    expect(missing).toEqual([]);
  });

  it.each(PAIRS)('%s on %s ≥ %d:1', (fg, bg, min) => {
    const ratio = contrast(theme[fg] ?? '', theme[bg] ?? '');
    expect(
      ratio,
      `${fg} ${String(theme[fg])} on ${bg} ${String(theme[bg])}`,
    ).toBeGreaterThanOrEqual(min);
  });

  it.each(FOCUS_SURFACES)('the focus ring shows on %s (one ring ≥ 3:1)', (surface) => {
    const back = theme[surface] ?? '';
    const best = Math.max(
      contrast(theme['focus-outer'] ?? '', back),
      contrast(theme['focus-inner'] ?? '', back),
    );
    expect(best).toBeGreaterThanOrEqual(LARGE);
  });

  it.each(['bg', 'surface', 'surface-sunken'])(
    'the focus ring’s outer ring alone is ≥ 3:1 on %s (D-114)',
    (surface) => {
      expect(contrast(theme['focus-outer'] ?? '', theme[surface] ?? '')).toBeGreaterThanOrEqual(
        LARGE,
      );
    },
  );

  it('the focus ring is a neutral grey, never mistaken for an error (D-114)', () => {
    const outer = theme['focus-outer'] ?? '';
    expect(saturation(outer), outer).toBeLessThanOrEqual(0.3);
    expect(outer.toLowerCase()).not.toBe((theme['danger'] ?? '').toLowerCase());
  });

  it('no text colour is darker than #1E2530', () => {
    const darker = TEXT_TOKENS.filter((t) => luminance(theme[t] ?? '') < luminance(INK) - 1e-9);
    expect(darker.map((t) => `${t} ${String(theme[t])}`)).toEqual([]);
  });
});

describe('red only for out of stock and errors (D-118)', () => {
  const isRed = (hex: string) => {
    const h = hue(hex);
    return saturation(hex) > 0.3 && (h >= 340 || h <= 15);
  };
  const accentTokens = (theme: Record<string, string>) =>
    Object.keys(theme).filter((t) => /^(box|tile)-/.test(t) || t === 'on-tile-strong');

  it.each(Object.entries(THEMES))('%s: no accent but out of stock is red', (_name, theme) => {
    const red = accentTokens(theme).filter((t) => isRed(theme[t] ?? ''));
    expect(red.filter((t) => !t.startsWith('box-out-'))).toEqual([]);
    // And out of stock is: rose, not another colour.
    expect(red.filter((t) => t.startsWith('box-out-')).length).toBeGreaterThanOrEqual(3);
  });

  it('every accent has its own hue: no two boxes, and no two sections, within 10°', () => {
    const apart = (hexes: string[]) => {
      const hues = hexes.map(hue);
      return Math.min(
        ...hues.flatMap((a, i) =>
          hues.slice(i + 1).map((b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b))),
        ),
      );
    };
    for (const theme of Object.values(THEMES)) {
      expect(apart(BOX_ACCENTS.map((a) => theme[`box-${a}-border`] ?? ''))).toBeGreaterThan(10);
      // Settings is slate (grey), so its hue says nothing.
      const hued = SECTION_HUES.filter((s) => s !== 'settings');
      expect(apart(hued.map((s) => theme[`tile-${s}-strong`] ?? ''))).toBeGreaterThan(10);
    }
  });
});

describe('the Dusk palette (D-078)', () => {
  it('keeps the agreed light values', () => {
    expect(LIGHT).toMatchObject({
      navy: '#172554',
      primary: '#2563eb',
      fg: '#1e2530',
      'fg-muted': '#4b5565',
      attention: '#f97316',
      'on-attention': '#1e2530',
      'low-bg': '#fff7ed',
      'low-border': '#fdba74',
      'low-icon': '#c2410c',
      'low-fg': '#7c2d12',
      'out-bg': '#9a3412',
      'out-fg': '#ffffff',
      bg: '#f3f6fb',
      border: '#dce3f0',
      'border-strong': '#c9d3e6',
    });
  });

  it('defines a dark value for every light token', () => {
    const light = Object.keys(tokens(themeBlock)).concat(Object.keys(tokens(rootBlock)));
    const dark = new Set(Object.keys(tokens(darkBlock)));
    expect(light.filter((t) => !dark.has(t))).toEqual([]);
  });
});

describe('red only for an invalid field (D-114)', () => {
  it("the browser's own :user-invalid glow is cleared, keeping the focus ring", () => {
    expect(css).toMatch(/:user-invalid:not\(:focus-visible\)\s*\{\s*box-shadow:\s*none;\s*\}/);
  });
});
