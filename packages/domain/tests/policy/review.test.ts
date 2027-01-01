import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Assessment, Finding, Lens, Opinion, Verdict } from '@sacty/contracts/policy';

import { aggregate, validateLenses, validateOpinion, validLens } from '../../src/policy.js';

const lenses = ['acceptance', 'scope', 'maintenance'] as const;
const orders: readonly (readonly (0 | 1 | 2)[])[] = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];

const must: Finding = {
  severity: 'must',
  criterion: 1,
  file: 'stock.ts',
  line: 2,
  detail: '下限が違う',
  evidence: '出庫後に残数が負になる',
};
const note: Finding = { ...must, severity: 'note', detail: '命名を検討' };
const opinion = (verdict: Verdict, ...findings: Finding[]): Opinion => ({ verdict, summary: '確認', findings });
const pass = opinion('pass');

test('the verdict of a review matches its findings', () => {
  validateOpinion(pass, 1);
  validateOpinion(opinion('pass', note), 1);
  validateOpinion(opinion('change', must, note), 1);
  validateOpinion(opinion('unsure'), 1);
  for (const bad of [
    {},
    { verdict: 'pass', summary: '確認' },
    { ...pass, extra: 1 },
    { ...pass, findings: null },
    { ...pass, summary: '' },
    opinion('pass', must),
    opinion('change'),
    opinion('change', note),
    opinion('unsure', must),
    opinion('needs_check'),
    opinion('pending'),
    { ...pass, verdict: 'approved' },
    opinion('pass', note, note, note, note),
    opinion('pass', { ...note, line: 0 }),
    opinion('pass', { ...note, line: 1.5 }),
    opinion('pass', { ...note, criterion: 2 }),
    opinion('pass', { ...note, criterion: 0 }),
    opinion('pass', { ...note, evidence: '' }),
    { ...pass, findings: [{ ...note, severity: 'high' }] },
  ]) {
    assert.throws(
      () => {
        validateOpinion(bad, 1);
      },
      Error,
      JSON.stringify(bad),
    );
  }
});

test('acceptance is always among the requested lenses', () => {
  validateLenses(['acceptance']);
  validateLenses(['maintenance', 'acceptance', 'scope']);
  for (const bad of [
    undefined,
    [],
    ['scope'],
    ['acceptance', 'acceptance'],
    ['acceptance', 'other'],
    ['acceptance', 'toString'],
    ['acceptance', 'scope', 'maintenance', 'acceptance'],
  ]) {
    assert.throws(() => {
      validateLenses(bad);
    });
  }
  assert.ok(validLens('scope'));
  for (const bad of ['counterexample', 'constructor', '', undefined]) assert.equal(validLens(bad), false);
});

test('nothing passes without a valid request', () => {
  assert.equal(aggregate([], 'v1', 1, {}).verdict, 'unsure');
  assert.equal(aggregate(['scope'], 'v1', 1, {}).verdict, 'unsure');
  assert.equal(aggregate(lenses, '', 1, {}).verdict, 'unsure');
  assert.equal(aggregate(lenses, 'v1', 0, {}).verdict, 'unsure');
  assert.equal(aggregate(lenses, 'v1', 6, {}).verdict, 'unsure');
});

test('the same finding of two reviewers is one problem', () => {
  const change = opinion('change', must, note);
  const all = Object.fromEntries(lenses.map((lens) => [lens, { lens, digest: 'v1', opinion: change }]));
  assert.deepEqual(aggregate(lenses, 'v1', 1, all), {
    verdict: 'change',
    missing: [],
    questions: [],
    blockers: [must],
    notes: [note],
  });
});

// Exercises every combination of three independent reviews, requested in every
// order. The reviews arrive in every order too, and may be asked again.
test('a conclusion neither depends on arrival nor loses evidence', () => {
  const cases: { name: string; opinion: unknown; expected: Verdict }[] = [
    { name: 'pass', opinion: pass, expected: 'pass' },
    { name: 'advice', opinion: opinion('pass', note), expected: 'pass' },
    { name: 'defect', opinion: opinion('change', must), expected: 'change' },
    { name: 'question', opinion: opinion('unsure'), expected: 'unsure' },
    { name: 'missing', opinion: undefined, expected: 'pending' },
    { name: 'stale', opinion: pass, expected: 'pending' },
    { name: 'misrouted', opinion: pass, expected: 'pending' },
    { name: 'contradiction', opinion: opinion('pass', must), expected: 'pending' },
    { name: 'no evidence', opinion: opinion('change', { ...must, evidence: '' }), expected: 'pending' },
    { name: 'unknown criterion', opinion: opinion('change', { ...must, criterion: 2 }), expected: 'pending' },
  ];
  const assess = (lens: Lens, value: unknown, digest = 'v1'): Assessment => ({
    lens,
    digest,
    opinion: value as Opinion,
  });

  for (const a of cases) {
    for (const b of cases) {
      for (const c of cases) {
        const picked = { acceptance: a, scope: b, maintenance: c };
        const label = `${a.name}, ${b.name}, ${c.name}`;
        for (const request of orders) {
          const names = request.map((i) => lenses[i]);
          const expecting = (verdict: Verdict): Lens[] =>
            names.filter((lens) => picked[lens].expected === verdict);
          const missing = expecting('pending');
          const questions = expecting('unsure');
          const defects = expecting('change').length > 0 ? 1 : 0;
          let baseline: unknown;
          for (const arrival of orders) {
            const reviews: Record<string, Assessment> = {};
            for (const i of arrival) {
              const lens = lenses[i];
              assert.equal(aggregate(names, 'v1', 1, reviews).verdict, 'pending', label);
              const { name, opinion: value } = picked[lens];
              if (name === 'missing') continue;
              if (name === 'stale') reviews[lens] = assess(lens, value, 'v0');
              else if (name === 'misrouted')
                reviews[lens] = assess(lens === 'scope' ? 'acceptance' : 'scope', value);
              else reviews[lens] = assess(lens, value);
            }
            const decision = aggregate(names, 'v1', 1, reviews);
            baseline ??= decision;
            assert.deepEqual(decision, baseline, label);
            assert.deepEqual(decision.missing, missing, label);
            assert.deepEqual(decision.questions, questions, label);
            if (missing.length > 0) assert.equal(decision.verdict, 'pending', label);

            for (const lens of missing) reviews[lens] = assess(lens, pass);
            const complete = aggregate(names, 'v1', 1, reviews);
            assert.deepEqual(complete.missing, [], label);
            assert.deepEqual(complete.questions, questions, label);
            if (questions.length > 0) assert.equal(complete.verdict, 'unsure', label);

            for (const lens of questions) reviews[lens] = assess(lens, pass);
            const answered = aggregate(names, 'v1', 1, reviews);
            assert.equal(answered.verdict, defects > 0 ? 'change' : 'pass', label);
            assert.equal(answered.blockers?.length, defects, label);
            assert.deepEqual(aggregate(names, 'v2', 1, reviews).missing, names, label);
          }
        }
      }
    }
  }
});
