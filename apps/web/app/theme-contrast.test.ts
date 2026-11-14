// @vitest-environment node
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

/**
 * The Graphite & tangerine tokens (D-127) in both themes: every pair the UI uses meets WCAG contrast (4.5:1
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
  // The add and create buttons (D-124; tangerine since D-127): ink on it, and on its hover.
  ['on-go', 'go', TEXT],
  ['on-go', 'go-hover', TEXT],
  ['low-fg', 'low-bg', TEXT],
  ['out-fg', 'out-bg', TEXT],
  ['danger', 'surface', TEXT],
  ['danger-fg', 'danger-bg', TEXT],
  ['success-fg', 'success-bg', TEXT],
  ['warning-fg', 'warning-bg', TEXT],
  ['info-fg', 'info-bg', TEXT],
  ['disabled-fg', 'disabled-bg', TEXT],
  ['fg-muted', 'disabled-bg', TEXT],
  ['on-chrome', 'chrome', TEXT],
  ['on-chrome-muted', 'chrome', TEXT],
  ['on-hero', 'hero', TEXT],
  ['on-hero-muted', 'hero', TEXT],
  ['tile-fg', 'tile', TEXT],
  ['on-tile-strong', 'tile-strong', TEXT],
  ['low-fg', 'surface', TEXT],
  ['attention-tint-fg', 'surface', TEXT],
  // The billing page (2026-11-14): the trial badge's words on its grey, and the plan's name and
  // the highlighted plan card's edge in tangerine on the card (large text, and an edge: 3:1).
  ['attention-tint-fg', 'info-bg', TEXT],
  ['attention', 'surface', LARGE],
  ['success-fg', 'surface', TEXT],
  // Icons and control edges (WCAG 1.4.11).
  ['low-icon', 'low-bg', LARGE],
  // The logo's blocks on the chrome (D-156).
  ['brand-mark', 'chrome', LARGE],
  ['brand-mark-soft', 'chrome', LARGE],
  ['brand-mark-accent', 'chrome', LARGE],
  ['control-border', 'surface', LARGE],
  ['control-border', 'bg', LARGE],
  ['primary', 'surface', LARGE],
  ['primary', 'bg', LARGE],
  // The current page's tangerine tile on the chrome, and the Add button on the page (D-127).
  ['tile-strong', 'chrome', LARGE],
  ['attention', 'surface', LARGE],
  // The bell's badge on the chrome.
  ['attention', 'chrome', LARGE],
  // The overview card's stock dots against the card.
  ['attention', 'hero', LARGE],
  ['low-border', 'hero', LARGE],
];

/** Surfaces a focused control can sit on; one ring of the two-tone focus ring must show. */
const FOCUS_SURFACES = ['bg', 'surface', 'surface-sunken', 'chrome', 'hero'];

/** Tokens used as text colours: none may be darker than #1E2530 (about 88% black). */
const TEXT_TOKENS = [...new Set(PAIRS.filter(([, , min]) => min === TEXT).map(([fg]) => fg))];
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

describe('one accent: tangerine, and red only for errors (D-127)', () => {
  const isRed = (hex: string) => {
    const h = hue(hex);
    return saturation(hex) > 0.3 && (h >= 345 || h <= 12);
  };

  it.each(Object.entries(THEMES))('%s: only danger tokens are red', (_name, theme) => {
    const red = Object.keys(theme).filter((t) => isRed(theme[t] ?? ''));
    expect(red.filter((t) => !t.startsWith('danger'))).toEqual([]);
  });

  it.each(Object.entries(THEMES))(
    '%s: the attention colour and the current tile are one tangerine',
    (_name, theme) => {
      expect(theme['tile-strong']).toBe(theme['attention']);
      const h = hue(theme['attention'] ?? '');
      expect(h).toBeGreaterThan(15);
      expect(h).toBeLessThan(35);
    },
  );

  it.each(Object.entries(THEMES))('%s: page, text and chrome are greys', (_name, theme) => {
    for (const t of ['bg', 'surface', 'surface-sunken', 'fg', 'fg-muted', 'chrome', 'hero']) {
      expect(saturation(theme[t] ?? ''), t).toBeLessThanOrEqual(0.2);
    }
  });
});

describe('the Graphite & tangerine palette (D-127)', () => {
  it('keeps the agreed light values', () => {
    expect(LIGHT).toMatchObject({
      bg: '#f3f4f6',
      surface: '#ffffff',
      fg: '#353c45',
      'fg-muted': '#5b6370',
      primary: '#353c45',
      'on-primary': '#ffffff',
      attention: '#f26b1d',
      'on-attention': '#262a30',
      hero: '#353c45',
      chrome: '#ffffff',
      'low-bg': '#fdf0c4',
      'low-fg': '#6b4a00',
      'out-bg': '#9c3a06',
      'out-fg': '#ffffff',
      border: '#e5e7eb',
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
