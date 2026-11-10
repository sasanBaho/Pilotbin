import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The fence around bulk deletion (D-177, design §7.2; S-4's exception): only the deletion store
 * deletes whole collections or Storage prefixes, and it does so only behind a purging tombstone
 * (company-purge.test.ts). The cloud checks, and their leftover sweep (check-sweep.ts), may clean
 * up their own throwaway data.
 */
const SRC = new URL('..', import.meta.url).pathname;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

describe('bulk deletion stays fenced', () => {
  it('recursiveDelete and deleteFiles appear only in the deletion store and the cloud checks', () => {
    const users = files(SRC)
      .filter((path) => path.endsWith('.ts') && !path.endsWith('.test.ts'))
      .filter((path) => /recursiveDelete|deleteFiles\(/.test(readFileSync(path, 'utf8')))
      .map((path) => relative(SRC, path))
      .filter(
        (path) =>
          !/^operator\/cloud-check-[a-z-]+\.ts$/.test(path) && path !== 'operator/check-sweep.ts',
      );
    expect(users).toEqual(['operator/deletion-store.ts']);
  });
});
