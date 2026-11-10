import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

const store = vi.hoisted((): FakeStore => ({
  docs: new Map(),
  committed: [],
  attempts: 0,
  reads: [],
  autoId: 0,
}));
vi.mock('../../../core/admin', async () => {
  const kit = await import('../../../core/fake-firestore.testkit');
  return kit.fakeAdmin(store);
});

import { Timestamp } from 'firebase-admin/firestore';

import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { createMovement } from './movement-repo';

/**
 * Every new movement carries its usage amounts, all four (D-101): the usage index holds only
 * documents that have every field, so one without them would drop out of the totals unseen.
 */
const context = { companyId: '0123456789abcdef0123456789abcdef', uid: 'alice' } as CompanyContext;
const now = Timestamp.fromMillis(Date.UTC(2026, 9, 25));
const movement = {
  itemId: 'itemAAAAAAAAAAAAAAA1',
  itemName: 'Tiramisu',
  unit: 'box',
  previousQuantity: 10,
  newQuantity: 8,
  delta: -2,
  source: { type: 'manual' as const },
  mode: 'delta' as const,
  performedBy: 'alice',
  performedByName: 'Alice',
  requestId: '00000000-0000-4000-8000-000000000001',
  createdAt: now,
};
const usage = { at: now, used: 2, received: 0, countedLower: 0, countedHigher: 0 };
const code = (run: () => void) => {
  try {
    run();
    return 'ok';
  } catch (error) {
    return error instanceof AppError ? `${error.code}:${error.message}` : 'other';
  }
};

describe('createMovement and usage (D-101)', () => {
  it('writes a movement with all four amounts', () => {
    const tx = { create: vi.fn() };
    createMovement(tx as never, context, 'mv_1', { ...movement, usage });
    expect(tx.create).toHaveBeenCalledOnce();
    expect(tx.create.mock.calls[0]?.[1]).toMatchObject({ usage });
  });

  it('refuses one without usage, or with any of the four amounts missing', () => {
    const tx = { create: vi.fn() };
    expect(
      code(() => {
        createMovement(tx as never, context, 'mv_2', movement as never);
      }),
    ).toMatch(/^INTERNAL/);
    for (const key of ['used', 'received', 'countedLower', 'countedHigher', 'at']) {
      const partial = Object.fromEntries(Object.entries(usage).filter(([k]) => k !== key));
      expect(
        code(() => {
          createMovement(tx as never, context, 'mv_3', { ...movement, usage: partial } as never);
        }),
        key,
      ).toMatch(/^INTERNAL/);
    }
    expect(tx.create).not.toHaveBeenCalled();
  });
});

/** Every call to createMovement under functions/src passes a `usage` (read from the source). */
describe('every movement writer passes usage', () => {
  const SRC = join(import.meta.dirname, '../../..');
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return files(path);
      return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
    });

  it('finds the writers, and each passes usage in its movement', () => {
    const calls: Array<[string, boolean]> = [];
    for (const path of files(SRC)) {
      const source = ts.createSourceFile(
        path,
        readFileSync(path, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );
      const visit = (node: ts.Node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'createMovement'
        ) {
          const arg = node.arguments[3];
          const hasUsage =
            arg !== undefined &&
            ts.isObjectLiteralExpression(arg) &&
            arg.properties.some(
              (p) => p.name !== undefined && ts.isIdentifier(p.name) && p.name.text === 'usage',
            );
          calls.push([relative(SRC, path), hasUsage]);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(calls.sort()).toEqual([
      // An import's commit (D-153): one imp_ movement per quantity change, usage zeros.
      ['features/imports/service/commit.ts', true],
      ['features/items/service/correction.ts', true],
      ['features/items/service/items.ts', true],
      ['features/items/service/stock.ts', true],
      // Deliveries (D-125).
      ['features/restock/service/orders.ts', true],
      // The deletion cloud check (D-177) seeds its throwaway company's movements through the
      // repo, so the D-008 guard (movement-writes.test.ts) still finds no other writer.
      ['operator/cloud-check-deletion.ts', true],
    ]);
  });
});
