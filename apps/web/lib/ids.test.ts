import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { requestIdSchema } from '@pilotbin/shared';
import { describe, expect, it, vi } from 'vitest';

import { newRequestId } from './ids';

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The browser's crypto over plain HTTP on a LAN address: getRandomValues, no randomUUID. */
const insecureCrypto = (
  fill: (bytes: Uint8Array) => void = (bytes) => crypto.getRandomValues(bytes),
) =>
  ({
    getRandomValues: <T extends ArrayBufferView | null>(array: T): T => {
      fill(array as unknown as Uint8Array);
      return array;
    },
  }) as unknown as Crypto;

describe('newRequestId', () => {
  it('uses randomUUID where the browser has it', () => {
    const randomUUID = vi.fn(() => '11111111-2222-4333-8444-555555555555' as const);
    const source = { randomUUID, getRandomValues: vi.fn() } as unknown as Crypto;
    expect(newRequestId(source)).toBe('11111111-2222-4333-8444-555555555555');
    expect(randomUUID).toHaveBeenCalledOnce();
  });

  it('without randomUUID (an insecure context), builds valid, distinct version-4 IDs', () => {
    const source = insecureCrypto();
    const ids = Array.from({ length: 200 }, () => newRequestId(source));
    for (const id of ids) {
      expect(id).toMatch(V4);
      expect(requestIdSchema.safeParse(id).success).toBe(true);
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('sets the version and variant bits whatever the random bytes are', () => {
    expect(newRequestId(insecureCrypto((bytes) => bytes.fill(0xff)))).toBe(
      'ffffffff-ffff-4fff-bfff-ffffffffffff',
    );
    expect(newRequestId(insecureCrypto((bytes) => bytes.fill(0x00)))).toBe(
      '00000000-0000-4000-8000-000000000000',
    );
    // Byte order and padding: 00 01 02 … 0f.
    expect(
      newRequestId(
        insecureCrypto((bytes) => {
          bytes.forEach((_, i) => (bytes[i] = i));
        }),
      ),
    ).toBe('00010203-0405-4607-8809-0a0b0c0d0e0f');
  });

  it('defaults to the global crypto', () => {
    expect(newRequestId()).toMatch(V4);
  });
});

/** The lint rule bans `crypto.randomUUID`; this catches any spelling the rule can't see. */
describe('nothing in the web app calls randomUUID but lib/ids.ts', () => {
  const WEB = join(import.meta.dirname, '..');
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (['node_modules', '.next', 'out', 'coverage'].includes(entry.name)) return [];
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return files(path);
      return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
    });

  it('finds randomUUID only in lib/ids.ts', () => {
    const all = files(WEB);
    expect(all.length).toBeGreaterThan(50);
    const users = all
      .filter((path) => readFileSync(path, 'utf8').includes('randomUUID'))
      .map((path) => relative(WEB, path));
    expect(users).toEqual(['lib/ids.ts']);
  });
});
