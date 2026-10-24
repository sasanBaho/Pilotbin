import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Stock movements are immutable (D-008, FR-STK-07): the only write anywhere under functions/src
 * is movement-repo.ts's one `tx.create`. ESLint keeps the 'stockMovements' literal in a few
 * files (D-075); this scan parses every source file and fails on any set, update, delete,
 * create or recursiveDelete whose target reaches stockMovements: directly, through a variable
 * (`const ref = …('stockMovements').doc(id); ref.update(…)`), through a query's results
 * (`snapshot.docs[0].ref.delete()`), or through a callback over them. Test files are left out:
 * they seed the in-memory fake store (`store.docs.set(path, …)`), not Firestore.
 */
const SRC = join(import.meta.dirname, '../../..');
const REPO = 'features/items/repo/movement-repo.ts';
const WRITES = new Set(['set', 'update', 'delete', 'create', 'recursiveDelete']);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

/** An identifier that names a property rather than referring to a variable. */
function isPropertyName(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    ((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) &&
      parent.name === node) ||
    ((ts.isPropertySignature(parent) || ts.isMethodDeclaration(parent)) && parent.name === node)
  );
}

/** Every movement write in one file's source, as its call text (first line). */
export function movementWrites(fileName: string, source: string): string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const tainted = new Set<string>();
  const mentions = (node: ts.Node): boolean => {
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      node.text === 'stockMovements'
    ) {
      return true;
    }
    // A variable reference, not a property name: `{ correct: … }` and `x.correct` don't refer to
    // a variable called `correct` (`{ correct }` does, and stays a reference).
    if (ts.isIdentifier(node) && tainted.has(node.text) && !isPropertyName(node)) return true;
    return ts.forEachChild(node, (child) => (mentions(child) ? true : undefined)) === true;
  };

  // Variables and callback parameters that hold a movement reference, query or snapshot, to a
  // fixed point.
  for (let grew = true; grew;) {
    grew = false;
    const taint = (name: ts.BindingName) => {
      if (ts.isIdentifier(name)) {
        if (!tainted.has(name.text)) {
          tainted.add(name.text);
          grew = true;
        }
      } else {
        for (const element of name.elements) {
          if (!ts.isOmittedExpression(element)) taint(element.name);
        }
      }
    };
    const visit = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && node.initializer && mentions(node.initializer)) {
        taint(node.name);
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        if (ts.isIdentifier(node.left) && mentions(node.right)) taint(node.left);
      }
      if (ts.isCallExpression(node) && mentions(node.expression)) {
        for (const arg of node.arguments) {
          if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) {
            for (const param of arg.parameters) taint(param.name);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }

  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      WRITES.has(node.expression.name.text)
    ) {
      // The receiver is the target (`ref.update()`), or the first argument is (`tx.set(ref, …)`).
      const target = node.arguments[0];
      if (mentions(node.expression.expression) || (target !== undefined && mentions(target))) {
        found.push(node.getText().split('\n')[0] ?? '');
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe('stock movements are written only by movement-repo.ts’s tx.create (D-008)', () => {
  it('no file under functions/src sets, updates or deletes a movement; the repo only creates one', () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(50);
    const writes: Record<string, string[]> = {};
    for (const path of files) {
      const found = movementWrites(path, readFileSync(path, 'utf8'));
      if (found.length > 0) writes[relative(SRC, path)] = found;
    }
    expect(writes).toEqual({
      [REPO]: ["tx.create(companyCollection(context, 'stockMovements').doc(id), parsed.data)"],
    });
  });

  // The scan itself: each shape it must catch, and the reads it must not.
  it.each([
    ["tx.update(companyCollection(c, 'stockMovements').doc(id), { delta: 1 });", 1],
    ["const ref = jobCompanyCollection(c, 'stockMovements').doc(id);\nawait ref.delete();", 1],
    ["const col = db.collection('stockMovements');\nconst r = col.doc(id);\nbatch.set(r, {});", 1],
    [
      "const snap = await jobCompanyCollection(c, 'stockMovements').get();\nsnap.docs.forEach((d) => d.ref.update({}));",
      1,
    ],
    ["await db.recursiveDelete(jobCompanyCollection(c, 'stockMovements'));", 1],
    ["const items = jobCompanyCollection(c, 'items');\nawait items.doc(id).update({});", 0],
    ["const snap = await tx.get(companyCollection(c, 'stockMovements').doc(id));", 0],
    ["store.set('stockMovements', 1); // a Map keyed by the name is still flagged", 1],
    // A property named like a tainted variable is not that variable (found 2026-10-24).
    [
      "const correct = jobCompanyCollection(c, 'stockMovements');\nconst CHECKS = { correct: 'x' };\nconst id = CHECKS.correct;\nawait db.recursiveDelete(jobCompanyDoc(id));",
      0,
    ],
    [
      "const correct = jobCompanyCollection(c, 'stockMovements');\nconst o = { correct };\nawait o.correct.doc(id).delete();",
      1,
    ],
  ])('%s → %i', (source, count) => {
    expect(movementWrites('sample.ts', source)).toHaveLength(count);
  });
});
