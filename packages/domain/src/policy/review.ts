import { canonicalJson } from '@sacty/contracts/json';
import type { Assessment, Decision, Finding, Opinion } from '@sacty/contracts/policy';
import { Lens } from '@sacty/contracts/policy';

import type { Loose } from './shape.js';
import { integer, list, lookup, shape, text } from './shape.js';
import { short } from './text.js';

const isFinding = shape<Finding>(
  { severity: text, criterion: integer, file: text, line: integer, detail: text, evidence: text },
  {},
);
const isOpinion = shape<Opinion>({ verdict: text, summary: text, findings: list(isFinding) }, {});
const isTexts = list(text);

function validFinding(finding: Loose<Finding>, count: number): boolean {
  return (
    (finding.severity === 'must' || finding.severity === 'note') &&
    finding.criterion >= 1 &&
    finding.criterion <= count &&
    finding.line >= 1 &&
    short(finding.file, 300) &&
    short(finding.detail, 200) &&
    short(finding.evidence, 200)
  );
}

function opinionProblem(value: unknown, count: number): string | undefined {
  if (!isOpinion(value) || !short(value.summary, 200) || value.findings.length > 3) {
    return 'レビューは200文字以内の要約と最大3件の指摘が必要です';
  }
  if (!value.findings.every((finding) => validFinding(finding, count))) {
    return '指摘には対象の条件、ファイル、行、根拠が必要です';
  }
  if (value.verdict !== 'pass' && value.verdict !== 'change' && value.verdict !== 'unsure') {
    return 'レビューの結論が不明です';
  }
  if ((value.verdict === 'change') !== value.findings.some((finding) => finding.severity === 'must')) {
    return '判定と必須指摘が一致しません';
  }
  return undefined;
}

/** `count` is the number of criteria that a finding can refer to. */
export function validateOpinion(value: unknown, count: number): asserts value is Opinion {
  const problem = opinionProblem(value, count);
  if (problem !== undefined) throw new Error(problem);
}

export function validLens(name: unknown): name is Lens {
  return text(name) && Object.hasOwn(Lens, name);
}

function lensesProblem(value: unknown): string | undefined {
  if (!isTexts(value) || value.length < 1 || value.length > 3) return 'レビュー観点を1〜3個選んでください';
  if (!value.every(validLens) || new Set(value).size !== value.length) {
    return 'レビュー観点は acceptance、scope、maintenance から重複なく選んでください';
  }
  if (!value.includes('acceptance')) return '受け入れ条件の確認は必須です';
  return undefined;
}

export function validateLenses(value: unknown): asserts value is Lens[] {
  const problem = lensesProblem(value);
  if (problem !== undefined) throw new Error(problem);
}

/**
 * Derives the conclusion from the adopted opinion of each requested lens. A
 * stale, missing or invalid opinion never erases the evidence of another lens.
 */
export function aggregate(
  names: readonly string[],
  digest: string,
  criteria: number,
  opinions: Readonly<Record<string, Assessment>>,
): Decision {
  if (lensesProblem(names) !== undefined || digest === '' || criteria < 1 || criteria > 5) {
    return { verdict: 'unsure' };
  }
  const missing: Lens[] = [];
  const questions: Lens[] = [];
  const findings = new Map<string, Finding>();
  for (const lens of names.filter(validLens)) {
    const assessment = lookup(opinions, lens);
    if (
      assessment?.lens !== lens ||
      assessment.digest !== digest ||
      opinionProblem(assessment.opinion, criteria) !== undefined
    ) {
      missing.push(lens);
      continue;
    }
    if (assessment.opinion.verdict === 'unsure') questions.push(lens);
    // The same finding from two reviewers is one problem.
    for (const finding of assessment.opinion.findings) {
      const key = canonicalJson(finding);
      if (!findings.has(key)) findings.set(key, finding);
    }
  }
  const blockers = [...findings.values()].filter((finding) => finding.severity === 'must');
  const notes = [...findings.values()].filter((finding) => finding.severity === 'note');
  let verdict: Decision['verdict'] = 'pass';
  if (missing.length > 0) verdict = 'pending';
  else if (questions.length > 0) verdict = 'unsure';
  else if (blockers.length > 0) verdict = 'change';
  return { verdict, missing, questions, blockers, notes };
}
