// @vitest-environment node
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

/**
 * The Permissions-Policy each Hosting config sends (D-179 §6, §9): the app may use the camera
 * itself, for the in-app scanner, and nothing else; the marketing site uses none.
 */
const ROOT = new URL('../../../', import.meta.url);

function permissionsPolicy(file: string): string | undefined {
  const config = JSON.parse(readFileSync(new URL(file, ROOT), 'utf8')) as {
    hosting: { headers: Array<{ headers: Array<{ key: string; value: string }> }> };
  };
  return config.hosting.headers
    .flatMap((h) => h.headers)
    .find((h) => h.key === 'Permissions-Policy')?.value;
}

describe('Permissions-Policy', () => {
  it.each(['firebase.json', 'firebase.test.json'])(
    '%s (the app): the camera for this origin only; microphone and the rest off',
    (file) => {
      expect(permissionsPolicy(file)).toBe(
        'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
      );
    },
  );

  it.each(['firebase.site.json', 'firebase.site.dev.json'])('%s (the site): no camera', (file) => {
    expect(permissionsPolicy(file)).toMatch(/^camera=\(\), /);
  });
});
