import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Correction, DecisionRecord, ResponseUse, Signal, Verdict } from '@sacty/contracts/policy';
import { maxEarlier } from '@sacty/contracts/policy';

import type { AdoptedProblem } from '../../src/policy.js';
import {
  adoptedProblems,
  decisionRef,
  openProblems,
  problemRef,
  problemsToAsk,
  problemsToHandOver,
  retractedVersion,
  settledProblem,
  withdrawnProblems,
} from '../../src/policy.js';

const fix = (name: string, ...refs: string[]): Correction => ({
  refs,
  basis: 'regression',
  source: `${name}の以前の結果`,
  example: `${name}の問題例`,
  expected: `${name}の必要な結果`,
});

function record(digest: string, verdict: Verdict, corrections: Correction[] = []): DecisionRecord {
  return {
    id: digest,
    candidate_id: digest,
    digest,
    inputs: digest,
    reports: {},
    judgment: { verdict, action: '次の行動', responses: [], corrections },
  };
}

const adopt = (digest: string, ...corrections: Correction[]): DecisionRecord =>
  record(digest, 'change', corrections);

type Reply = readonly [decision: number, number: number, use: ResponseUse];

/** Numbers the replies earlier-1, earlier-2 and so on, as one decision does. */
function answer(verdict: Verdict, ...replies: Reply[]): DecisionRecord {
  const answered = record('answered', verdict);
  const signals: Record<string, Signal> = {};
  for (const [i, [decision, number, use]] of replies.entries()) {
    const ref = `earlier-${i + 1}`;
    signals[ref] = { file: decisionRef(decision), line: number, fact: '', impact: '', uncertainty: '' };
    answered.judgment.responses.push({ ref, use, reason: `${use}の理由` });
  }
  answered.reports = { earlier: { lens: 'earlier', digest: 'answered', summary: '以前の問題', signals } };
  return answered;
}

const under = (conditions: number, r: DecisionRecord): DecisionRecord => ({
  ...r,
  conditions_revision: conditions,
});

const problem = (decision: number, number: number, changes: Partial<AdoptedProblem> = {}): AdoptedProblem => ({
  decision,
  number,
  digest: 'd1',
  fix: fix('甲'),
  rewrite_in: 0,
  rewrite: 0,
  judged: decision,
  judged_revision: 0,
  revision: 0,
  withdrawn: 0,
  reason: '',
  rejected: 0,
  waiting: '',
  ...changes,
});

const positions = (problems: readonly AdoptedProblem[]): string[] =>
  problems.map(({ decision, number }) => `${decision}:${number}`);

test('a rewrite keeps the original evidence', () => {
  const [a, b, c] = [fix('甲'), fix('乙'), fix('丙', 'earlier-1', 'scope-1', 'earlier-9')];
  const second = answer('change', [1, 1, 'fix'], [1, 2, 'keep'], [7, 1, 'dismiss']);
  second.digest = 'd2';
  second.judgment.corrections = [c];
  assert.deepEqual(adoptedProblems([adopt('d1', a, b), second], 0), [
    problem(1, 1, { fix: a, rewrite_in: 2, rewrite: 1, judged: 2 }),
    problem(1, 2, { fix: b, judged: 2 }),
    problem(2, 1, { fix: c, digest: 'd2' }),
  ]);
});

test('a repair of a published version adds its problems between two decisions', () => {
  const text = { basis: 'regression', source: '以前の結果', example: '例', expected: '必要な結果' } as const;
  const repairs = [{ decisions: 1, digest: 'd1', conditions_revision: 7, corrections: [text] }];
  const adopted = problem(1, 1, { pull: 1, fix: text, judged_revision: 7, revision: 7 });
  const pass = record('d1', 'pass');
  assert.deepEqual(adoptedProblems([], 0, repairs), [], 'judged before the repair');
  assert.deepEqual(adoptedProblems([pass], 0, repairs), [adopted]);

  // The name of a decision with the same number does not answer it.
  assert.equal(problemRef(adopted), 'pull-1');
  assert.deepEqual(adoptedProblems([pass, answer('pass', [1, 1, 'dismiss'])], 0, repairs), [adopted]);
  const reply = answer('pass', [1, 1, 'dismiss']);
  reply.reports.earlier.signals['earlier-1'].file = problemRef(adopted);
  assert.equal(adoptedProblems([pass, reply], 0, repairs)[0].withdrawn, 2);
});

test('only a decision to change the code adopts a problem', () => {
  assert.deepEqual(adoptedProblems([], 0), []);
  assert.deepEqual(adoptedProblems([record('d1', 'unsure', [fix('甲')])], 0), []);
});

test('only an answer changes the state of a problem', () => {
  const one = (use: ResponseUse): Reply => [1, 1, use];
  interface Expected {
    withdrawn?: number;
    rejected?: number;
    waiting?: string;
  }
  const cases: [name: string, rejected: number, answers: DecisionRecord[], expected: Expected][] = [
    ['adopted', 0, [], {}],
    ['not asked', 0, [answer('pass')], {}],
    ['kept', 0, [answer('pass', one('keep'))], {}],
    ['fixed again', 0, [answer('change', one('fix'))], {}],
    ['withdrawn by a pass', 0, [answer('pass', one('dismiss'))], { withdrawn: 2 }],
    ['withdrawn by a repair', 0, [answer('change', one('dismiss'))], { withdrawn: 2 }],
    ['dismissed by a question', 0, [answer('unsure', one('dismiss'))], { waiting: 'dismiss' }],
    ['dismissed for a check', 0, [answer('needs_check', one('dismiss'))], { waiting: 'dismiss' }],
    ['asked by a question', 0, [answer('unsure', one('ask'))], { waiting: 'ask' }],
    ['asked for a check', 0, [answer('needs_check', one('ask'))], { waiting: 'ask' }],
    [
      'concluded later',
      0,
      [answer('unsure', one('dismiss')), answer('pass', one('dismiss'))],
      { withdrawn: 3 },
    ],
    ['taken back', 0, [answer('change', one('dismiss')), answer('pass', one('keep'))], {}],
    ['rejected', 2, [answer('pass', one('dismiss'))], { rejected: 2 }],
    ['rejected through a later pass', 3, [answer('change', one('dismiss')), answer('pass')], { rejected: 3 }],
    ['kept after a rejection', 2, [answer('pass', one('dismiss')), answer('pass', one('keep'))], {}],
    [
      'withdrawn after a rejection',
      2,
      [answer('pass', one('dismiss')), answer('pass', one('dismiss'))],
      { withdrawn: 3 },
    ],
  ];
  for (const [name, voided, answers, { withdrawn = 0, rejected = 0, waiting = '' }] of cases) {
    const problems = adoptedProblems([adopt('d1', fix('甲')), ...answers], voided);
    assert.equal(problems.length, 1, name);
    for (const found of problems) {
      assert.deepEqual([found.withdrawn, found.rejected, found.waiting], [withdrawn, rejected, waiting], name);
      if (withdrawn > 0) assert.equal(found.reason, 'dismissの理由', name);
      assert.equal(settledProblem(found, 0), withdrawn > 0, name);
    }
    assert.equal(openProblems(problems, 0).length, withdrawn > 0 ? 0 : 1, name);
  }
});

test('an amendment reopens a withdrawal', () => {
  const records = [adopt('d1', fix('甲')), answer('pass', [1, 1, 'dismiss'])];
  const problems = adoptedProblems(records, 0);
  assert.equal(openProblems(problems, 0).length, 0);
  assert.equal(openProblems(problems, 7).length, 1);

  // A question under the new conditions does not renew the old withdrawal.
  const asked = adoptedProblems([...records, under(7, answer('unsure', [1, 1, 'ask']))], 0);
  const waiting = {
    withdrawn: 2,
    reason: 'dismissの理由',
    waiting: 'ask',
    judged: 3,
    judged_revision: 7,
  } as const;
  assert.deepEqual(asked, [problem(1, 1, waiting)]);
  assert.equal(openProblems(asked, 7).length, 1);

  const renewed = adoptedProblems([...records, under(7, answer('pass', [1, 1, 'dismiss']))], 0);
  assert.equal(openProblems(renewed, 7).length, 0);
  assert.equal(openProblems(renewed, 0).length, 1);
});

test('the next decision starts with the open questions', () => {
  const open = [
    problem(1, 1, { judged: 4 }),
    problem(1, 2, { judged: 4 }),
    problem(1, 3, { judged: 1 }),
    problem(2, 1, { judged: 4, waiting: 'ask' }),
    problem(2, 2, { judged: 3, rejected: 3 }),
    problem(3, 1, { judged: 3 }),
    problem(3, 2, { judged: 4, waiting: 'dismiss' }),
    problem(4, 1, { judged: 4 }),
  ];
  const before = positions(open);
  const { asked, left } = problemsToAsk(open);
  assert.deepEqual(positions(asked), ['2:2', '2:1', '3:2', '1:3', '3:1', '1:1']);
  assert.equal(left, open.length - maxEarlier);
  assert.deepEqual(positions(open), before);
  assert.equal(problemsToAsk(open.slice(0, maxEarlier)).left, 0);
  assert.deepEqual(problemsToAsk([]), { asked: [], left: 0 });
});

test('an author receives only what the decision maker has settled on', () => {
  const open = [
    problem(1, 1, { judged_revision: 7 }),
    problem(1, 2, { judged_revision: 0 }),
    problem(1, 3, { judged_revision: 7, waiting: 'dismiss' }),
    problem(1, 4, { judged_revision: 7, waiting: 'ask' }),
    problem(1, 5, { judged_revision: 7, rejected: 2 }),
    problem(3, 1, { judged_revision: 7 }),
  ];
  assert.deepEqual(positions(problemsToHandOver(open, 7, 0)), ['1:1', '1:4', '1:5', '3:1']);
  assert.deepEqual(positions(problemsToHandOver(open, 7, 3)), ['1:1', '1:4', '1:5']);
});

test('a problem of a published version is no correction of the decision before its repair', () => {
  const open = [problem(0, 1, { pull: 1 }), problem(3, 1, { pull: 2 }), problem(3, 2)];
  const handedOver = (included: number): string[] =>
    problemsToHandOver(open, 0, included).map((found) => `${problemRef(found)}:${found.number}`);
  assert.deepEqual(handedOver(0), ['pull-1:1', 'pull-2:1', 'decision-3:2']);
  assert.deepEqual(handedOver(3), ['pull-1:1', 'pull-2:1']);
});

test('a withdrawal follows the position of a problem, not its wording', () => {
  const same = (digest: string): DecisionRecord => adopt(digest, fix('甲'), fix('甲'));
  const gone = answer('change', [1, 1, 'dismiss']);
  const cases: [name: string, records: DecisionRecord[], expected: string[]][] = [
    ['adopted only', [], []],
    ['withdrawn', [gone], ['1:1']],
    ['unsure is not final', [answer('unsure', [1, 1, 'dismiss'])], []],
    ['same wording adopted elsewhere', [gone, same('d3')], ['1:1']],
    ['same wording kept elsewhere', [gone, same('d3'), answer('pass', [3, 1, 'keep'])], ['1:1']],
    ['the other correction kept', [gone, answer('pass', [1, 2, 'keep'])], ['1:1']],
    ['newest first', [gone, answer('pass', [1, 2, 'dismiss'])], ['1:2', '1:1']],
    ['last adopted first', [answer('pass', [1, 1, 'dismiss'], [1, 2, 'dismiss'])], ['1:2', '1:1']],
    ['answered again', [gone, answer('pass', [1, 1, 'keep'])], []],
    ['kept while a question is open', [gone, answer('unsure', [1, 1, 'keep'])], []],
  ];
  for (const [name, records, expected] of cases) {
    assert.deepEqual(
      positions(withdrawnProblems(adoptedProblems([same('d1'), ...records], 0))),
      expected,
      name,
    );
  }
});

test('a version is retracted only with an answer for each of its problems', () => {
  const rewrite = answer('change', [1, 1, 'fix']);
  rewrite.digest = 'd2';
  rewrite.judgment.corrections = [fix('乙', 'earlier-1')];
  const both = answer('change', [1, 1, 'dismiss'], [2, 1, 'dismiss']);
  const cases: [name: string, last: DecisionRecord, revision: number, first: boolean, second: boolean][] = [
    ['both withdrawn', both, 0, true, true],
    ['only the rewrite', answer('change', [1, 1, 'keep'], [2, 1, 'dismiss']), 0, false, true],
    ['only the original', answer('change', [1, 1, 'dismiss'], [2, 1, 'keep']), 0, true, false],
    ['under old conditions', both, 7, false, false],
  ];
  for (const [name, last, revision, first, second] of cases) {
    const problems = adoptedProblems([adopt('d1', fix('甲')), rewrite, last], 0);
    assert.equal(retractedVersion(problems, 'd1', revision), first, name);
    assert.equal(retractedVersion(problems, 'd2', revision), second, name);
    // A version without any problem was never held back.
    assert.equal(retractedVersion(problems, 'answered', revision), false, name);
  }
  const partly = adoptedProblems([adopt('d1', fix('甲'), fix('乙')), answer('change', [1, 1, 'dismiss'])], 0);
  assert.equal(retractedVersion(partly, 'd1', 0), false);
});
