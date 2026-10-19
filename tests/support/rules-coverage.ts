import { mkdirSync, writeFileSync } from 'node:fs';

import { emulators, PROJECT_ID, REPO_ROOT } from './emulators';

/**
 * Firestore rules coverage (TEST_STRATEGY §4, D-052). The test Firestore emulator records every
 * rules expression it evaluates; we archive its report as a CI artifact and gate on it.
 */

/** Where CI picks the artifact up (gitignored). */
export const COVERAGE_DIR = 'coverage/rules';

interface CoverageValue {
  value?: { boolValue?: boolean } & Record<string, unknown>;
  count: number;
}

interface CoverageNode {
  sourcePosition?: { line: number; column: number };
  values?: CoverageValue[];
  children?: CoverageNode[];
}

export interface CoverageReport {
  rules: { files: Array<{ name?: string; content: string }> };
  report: CoverageNode[];
}

export interface CoverageSummary {
  expressions: number;
  booleanExpressions: number;
  /** Boolean expressions only ever true, or only ever false. */
  oneSided: Array<{ line: number; column: number; true: number; false: number; source: string }>;
  /** `allow` statements whose condition was never evaluated (constant `if false` excluded). */
  unevaluatedAllows: Array<{ line: number; source: string }>;
}

const base = () =>
  `http://${emulators.firestore.host}:${String(emulators.firestore.port)}/emulator/v1/projects/${PROJECT_ID}:ruleCoverage`;

export async function fetchCoverage(): Promise<{ json: CoverageReport; html: string }> {
  const [json, html] = await Promise.all([
    fetch(base()).then((res) => res.json() as Promise<CoverageReport>),
    fetch(`${base()}.html`).then((res) => res.text()),
  ]);
  return { json, html };
}

function flatten(nodes: CoverageNode[], out: CoverageNode[] = []): CoverageNode[] {
  for (const node of nodes) {
    if (node.sourcePosition !== undefined) out.push(node);
    flatten(node.children ?? [], out);
  }
  return out;
}

/**
 * The gate: every boolean expression the rules evaluate must have been seen both true and false,
 * and every `allow` with a non-constant condition must have been evaluated. A rule or clause
 * that the suite never exercises in both directions fails it.
 */
export function summarize(coverage: CoverageReport): CoverageSummary {
  const source = (coverage.rules.files[0]?.content ?? '').split('\n');
  const nodes = flatten(coverage.report);
  const oneSided: CoverageSummary['oneSided'] = [];
  let booleanExpressions = 0;
  for (const node of nodes) {
    const count = (b: boolean) =>
      (node.values ?? [])
        .filter((v) => v.value?.boolValue === b)
        .reduce((sum, v) => sum + v.count, 0);
    const t = count(true);
    const f = count(false);
    if (t + f === 0) continue;
    booleanExpressions += 1;
    if (t === 0 || f === 0) {
      const { line, column } = node.sourcePosition ?? { line: 0, column: 0 };
      oneSided.push({ line, column, true: t, false: f, source: source[line - 1]?.trim() ?? '' });
    }
  }
  const evaluatedLines = new Set(nodes.map((n) => n.sourcePosition?.line));
  const unevaluatedAllows = source.flatMap((text, i) => {
    const allow = /^\s*allow\s+[\w\s,]+:\s*if\s+(.+);/.exec(text);
    if (allow === null || allow[1]?.trim() === 'false') return [];
    return evaluatedLines.has(i + 1) ? [] : [{ line: i + 1, source: text.trim() }];
  });
  return { expressions: nodes.length, booleanExpressions, oneSided, unevaluatedAllows };
}

/** Writes the raw report (JSON + HTML) and the summary for the CI artifact. */
export function writeCoverageArtifact(
  coverage: { json: CoverageReport; html: string },
  summary: CoverageSummary,
): string {
  const dir = `${REPO_ROOT}${COVERAGE_DIR}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/firestore-rules-coverage.json`, JSON.stringify(coverage.json));
  writeFileSync(`${dir}/firestore-rules-coverage.html`, coverage.html);
  writeFileSync(
    `${dir}/summary.json`,
    `${JSON.stringify({ project: PROJECT_ID, generatedAt: new Date().toISOString(), ...summary }, null, 2)}\n`,
  );
  return dir;
}
