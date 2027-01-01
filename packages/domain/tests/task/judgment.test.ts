import assert from 'node:assert/strict';
import { test } from 'node:test';

import { digest } from '@sacty/contracts/digest';
import type { Assessment, Verdict } from '@sacty/contracts/policy';
import type { BehaviorRun, Pinned, Preparation, Task } from '@sacty/contracts/task';

import { startRun } from '../../src/behavior.js';
import {
  checked,
  criteria,
  currentBehavior,
  currentHistory,
  currentJudgment,
  decision,
  decisionReports,
  judgmentBasis,
  readyToJudge,
} from '../../src/task.js';
import type { Decided } from './support.js';
import { check, decide, newTask, observed, withVersion } from './support.js';

const amendment = {
  revision: 9,
  number: 1,
  before: '在庫がなければ 0 を表示する',
  after: '在庫がなければ空欄にする',
};

type Change = (task: Decided) => void;

function changed(task: Decided, change: Change): Task {
  const copy = structuredClone(task);
  change(copy);
  return copy;
}

test('a judgment applies only to the evidence that it was based on', () => {
  const task = decide(withVersion(newTask(), 'd1'));
  assert.equal(currentJudgment(task)?.verdict, 'pass');
  assert.ok(checked(task));

  const changes: Record<string, Change> = {
    'another version': (t) => void (t.candidate.digest = 'd2'),
    'another attempt with the same content': (t) => void (t.candidate.id = 'other'),
    'a reply without an edit': (t) => void (t.candidate.kept = 10),
    'another amendment': (t) => void (t.amendments = [amendment]),
    'a new answer': (t) => void (t.answers = { plan: { question: '', answer: '空欄にする', revision: 10 } }),
    'a new direction': (t) => void (t.guidance = '空欄にする'),
    'other settings': (t) => void (t.pin_digest = 'p2'),
    'another proposal': (t) => {
      t.brief = { goal: '表示', criteria: criteria(t), approach: ['直す'], excludes: [], question: '' };
    },
    'a failed check': (t) => void (t.checks = [check({ exit: 1 })]),
    'an altered log': (t) => void (t.checks[0].output = '別の出力'),
    'altered checks with their own seal': (t) => {
      t.checks = [check({ output: '別の出力' })];
      t.check_seal = digest(t.checks);
    },
    'a missing report': (t) => void delete t.reports.scope,
    'an altered report': (t) => void (t.reports.scope.summary = '別の要約'),
    'an altered verdict': (t) => void (t.decisions[0].judgment.verdict = 'pending'),
    'altered inputs': (t) => void (t.decisions[0].inputs = 'other'),
    'other conditions': (t) => void (t.decisions[0].conditions_revision = 3),
    'an unfinished comparison': (t) => {
      t.measuring = { candidate_id: 'id-d1', digest: 'd1', scope: 's1', binding: 'b1', image: 'worker' };
    },
    'reviewers only': (t) => void (t.agent_names = { review: 'critic' }),
  };
  for (const [name, change] of Object.entries(changes)) {
    const altered = changed(task, change);
    assert.equal(currentJudgment(altered), undefined, name);
    assert.equal(checked(altered), false, name);
  }
});

test('later events do not make a judgment obsolete', () => {
  const task = decide(withVersion(newTask(), 'd1'));
  const changes: Record<string, Change> = {
    progress: (t) => void Object.assign(t, { state: 'approved', revision: 20, updated: 5, runs: 7 }),
    // Empty and absent values mean the same.
    cleared: (t) => void Object.assign(t, { guidance: '', answers: {}, behavior: [], amendments: [] }),
    'an assessment': (t) => {
      t.feedback = [{ revision: 11, ref: 'decision-1', mode: 'reject', reason: '不足' }];
    },
    'the requester': (t) => void (t.created_by = { id: 'user', name: '依頼者', source: 'login' }),
  };
  for (const [name, change] of Object.entries(changes)) {
    assert.ok(currentJudgment(changed(task, change)) !== undefined, name);
  }
});

test('only the last decision can be current', () => {
  const first = decide(withVersion(newTask(), 'd1'));
  const second = decide(first, { verdict: 'unsure' });
  assert.equal(currentJudgment(second)?.verdict, 'unsure');
  assert.equal(checked(second), false);
  const reordered = { ...second, decisions: second.decisions.toReversed() };
  assert.equal(currentJudgment(reordered), undefined);
  const rewritten = changed(second, (t) => void (t.decisions[0].judgment.action = '別の行動'));
  assert.equal(currentJudgment(rewritten), undefined);
});

test('the conclusion lists what is still missing', () => {
  assert.deepEqual(decision(newTask()), { verdict: 'pending' });
  const task = withVersion(newTask(), 'd1');
  assert.deepEqual(decision({ ...task, reports: {} }).missing, ['acceptance', 'scope', 'maintenance']);
  assert.deepEqual(decision(task), { verdict: 'pending', missing: [] });
  assert.deepEqual(decision(decide(task, { verdict: 'needs_check' })), { verdict: 'needs_check', missing: [] });
  // A report on the same content under earlier criteria is missing again.
  assert.equal(decision({ ...task, amendments: [amendment] }).missing?.length, 3);

  const measuring: BehaviorRun = {
    candidate_id: 'id-d1',
    digest: 'd1',
    scope: 's1',
    binding: 'b1',
    image: 'worker',
  };
  assert.deepEqual(decision({ ...task, stage: 'observe', measuring }).missing, ['counterexample']);
});

test('without an orchestrator, every reviewer has to pass the current version', () => {
  const opinion = (verdict: Verdict, version = 'd1'): Record<string, Assessment> => ({
    acceptance: {
      lens: 'acceptance',
      digest: version,
      opinion: { verdict, summary: '確認した', findings: [] },
    },
  });
  const task = withVersion(newTask({ agent_names: { review: 'critic' } }), 'd1');
  assert.equal(decision(task).verdict, 'pending');
  assert.ok(checked({ ...task, reviews: opinion('pass') }));
  assert.equal(checked({ ...task, reviews: opinion('pass', 'd0') }), false);
  assert.deepEqual(decision({ ...task, reviews: opinion('unsure') }).questions, ['acceptance']);
  assert.equal(checked({ ...task, reviews: opinion('pass'), checked: 'd0' }), false);
});

test('a test that no longer runs has to be answered', () => {
  const listed = (...files: string[]) => check({ test_selection: { count: files.length, files } });
  const environment = (...files: string[]): Preparation => ({
    name: 'node',
    image: 'worker',
    reason: '依頼時の指定',
    survey: { commit: 'b0', files: 1, bytes: 1, tests: 2 },
    baseline: { owner: 'task', key: 'k1', checks: [listed(...files)], passed: true },
  });
  const start = newTask({ environment: environment('a.test.ts', 'c.test.ts') });
  const task = withVersion(start, 'd1', [listed('b.test.ts', 'c.test.ts')]);
  assert.deepEqual(Object.keys(decisionReports(task)).sort(), [
    'acceptance',
    'maintenance',
    'scope',
    'verification',
  ]);
  assert.equal(Object.keys(task.reports ?? {}).length, 3);
  assert.equal(currentJudgment(decide(task)), undefined);

  const responses = [{ ref: 'verification-1', use: 'dismiss', reason: 'b.test.ts に統合した' }] as const;
  const answered = decide(task, { responses: [...responses] });
  assert.ok(checked(answered));
  assert.equal(currentJudgment({ ...answered, environment: environment('b.test.ts', 'c.test.ts') }), undefined);
});

test('a configured comparison is part of the evidence', () => {
  const comparison = { command: ['/usr/bin/node', 'probe.mjs'], input: '数量' };
  const project = { path: '', branch: 'main', checks: [], max_files: 0, max_lines: 0 };
  const pinned: Pick<Pinned, 'project'> = { project: { ...project, comparison } };
  const start = withVersion(newTask(), 'd1');
  assert.ok(readyToJudge(start, { project }));
  assert.equal(readyToJudge(start, pinned), false);

  const run = startRun(start, criteria(start), comparison, 'worker');
  const skipped: BehaviorRun = {
    ...run,
    id: 'r1',
    probe_id: 'r1',
    summary: '画面だけの変更',
    status: 'skipped',
  };
  const task = { ...start, behavior: [skipped] };
  assert.ok(readyToJudge(task, pinned));
  assert.equal(currentBehavior(task), skipped);
  assert.equal(currentHistory(task)?.current, skipped);
  assert.ok(Object.hasOwn(judgmentBasis(task).reports, 'comparison'));

  assert.equal(readyToJudge({ ...task, measuring: run }, pinned), false);
  // The same content under other criteria has to be measured again.
  const amended = observed({ ...task, amendments: [amendment] });
  assert.equal(currentBehavior(amended), undefined);
  assert.equal(readyToJudge(amended, pinned), false);
  assert.equal(currentBehavior({ ...task, checks: [check({ exit: 1 })] }), undefined);
});
