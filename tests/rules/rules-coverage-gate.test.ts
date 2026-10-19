import { describe, expect, it } from 'vitest';

import { summarize, type CoverageReport } from '../support/rules-coverage';

/** The coverage gate's own logic, on synthetic emulator reports (D-052). */
const RULES = [
  "rules_version = '2';",
  'service cloud.firestore {',
  '  match /a/{id} {',
  '    allow read: if request.auth != null;',
  '    allow write: if false;',
  '  }',
  '  match /b/{id} {',
  '    allow read: if request.auth.uid == id;',
  '  }',
  '}',
].join('\n');

const node = (line: number, column: number, t: number, f: number) => ({
  sourcePosition: { line, column },
  values: [
    ...(t > 0 ? [{ value: { boolValue: true }, count: t }] : []),
    ...(f > 0 ? [{ value: { boolValue: false }, count: f }] : []),
  ],
});

const report = (...nodes: ReturnType<typeof node>[]): CoverageReport => ({
  rules: { files: [{ content: RULES }] },
  report: nodes,
});

describe('rules coverage gate', () => {
  it('passes when every non-constant allow ran and every boolean went both ways', () => {
    const summary = summarize(report(node(4, 20, 3, 2), node(8, 20, 1, 5)));
    expect(summary).toMatchObject({ booleanExpressions: 2, oneSided: [], unevaluatedAllows: [] });
  });

  it('flags an expression only ever true or only ever false', () => {
    const summary = summarize(report(node(4, 20, 3, 0), node(8, 20, 0, 5)));
    expect(summary.oneSided.map((o) => [o.line, o.true, o.false])).toEqual([
      [4, 3, 0],
      [8, 0, 5],
    ]);
  });

  it('flags an allow whose condition never ran, but not a constant `if false`', () => {
    const summary = summarize(report(node(4, 20, 3, 2)));
    expect(summary.unevaluatedAllows).toEqual([
      { line: 8, source: 'allow read: if request.auth.uid == id;' },
    ]);
  });

  it('counts nested expressions too', () => {
    const nested = { ...node(4, 20, 2, 2), children: [node(4, 30, 4, 0)] };
    expect(summarize(report(nested, node(8, 20, 1, 1))).oneSided).toHaveLength(1);
  });
});
