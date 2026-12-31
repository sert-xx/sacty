import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { DecisionRecord, Verdict } from '@sacty/contracts/policy';
import type { Attempt, Feedback, Output, Part, Recollection, Task, Verification } from '@sacty/contracts/task';

import {
  awaited,
  canEscalate,
  checkRef,
  criteria,
  criteriaAt,
  currentDigest,
  earlyObserver,
  feedbackActions,
  halted,
  lacksCheck,
  latest,
  overruled,
  pendingParts,
  repairedTrial,
  sameTrials,
  sentBack,
  shorten,
  target,
  validAssignment,
  validParts,
  verified,
  withdrawn,
} from '../../src/task.js';
import { check, decide, newTask, withVersion } from './support.js';

const original = '在庫がなければ 0 を表示する';
const amendments = [
  { revision: 12, number: 1, before: original, after: '在庫がなければ空欄にする' },
  { revision: 15, number: 2, after: '注文を残す' },
];

function attempt(changes: Partial<Attempt> = {}): Attempt {
  return {
    spec: { id: 'attempt', runtime: 'r1', image: 'worker', stage: 'implement', ttl_seconds: 60 },
    digest: 'd1',
    started: 1,
    deadline: 2,
    created: true,
    confirmed: true,
    dispatched: true,
    ...changes,
  };
}

test('the criteria can be read at every amendment', () => {
  const task = newTask({ amendments });
  assert.deepEqual(criteria(task), ['在庫がなければ空欄にする', '注文を残す']);
  assert.deepEqual(criteriaAt(task, 0), [original]);
  assert.deepEqual(criteriaAt(task, 12), ['在庫がなければ空欄にする']);
  assert.deepEqual(criteriaAt(task, 15), criteria(task));
  assert.equal(criteriaAt(task, 13), undefined);
  assert.equal(criteriaAt(task, 20), undefined);
  // An approved proposal replaces the criteria of the request.
  const brief = { goal: '表示', criteria: ['0 を表示する'], approach: ['直す'], excludes: [], question: '' };
  assert.deepEqual(criteria(newTask({ brief })), ['0 を表示する']);
  assert.throws(() => criteria({ ...task, brief }), /変更する前の条件/);
});

test('an amendment gives the same content another target', () => {
  assert.equal(target(newTask()), 'b0');
  const task = withVersion(newTask(), 'd1');
  assert.equal(currentDigest(task), 'd1');
  assert.equal(target(task), 'd1');
  const [first] = amendments;
  const amended = target({ ...task, amendments: [first] });
  assert.notEqual(amended, 'd1');
  assert.notEqual(target({ ...task, amendments }), amended);
});

test('only successful checks on the current version verify it', () => {
  const task = withVersion(newTask(), 'd1', [check(), check({ command: ['lint'] })]);
  assert.ok(verified(task));
  const cases: Record<string, Partial<Task>> = {
    'no version': { candidate: undefined },
    'another version': { checked: 'd0' },
    'no checks': { checks: [] },
    'fewer checks': { checks: [check()] },
    'no seal': { check_seal: undefined },
  };
  for (const [name, change] of Object.entries(cases)) {
    assert.equal(verified({ ...task, ...change }), false, name);
  }
  assert.equal(verified(withVersion(newTask(), 'd1', [check(), check({ exit: 1 })])), false);
  assert.equal(verified(withVersion(newTask(), 'd1', [check({ command: [] })])), false);
});

test('a request to revise is open until the author replies to that version', () => {
  const task = withVersion(newTask(), 'd1');
  const request = { revision: 10, candidate_id: 'id-d1', digest: 'd1' };
  assert.equal(awaited(task), false);
  assert.ok(awaited({ ...task, sent_back: [request] }));
  assert.equal(awaited({ ...withVersion(newTask(), 'd2'), sent_back: [request] }), false, 'another version');
  assert.equal(awaited({ ...task, sent_back: [request], amendments }), false, 'other criteria');

  const candidate = { id: 'id-d1', digest: 'd1', paths: [], added: 1, deleted: 0, summary: '', kept: 11 };
  const kept = { ...task, candidate, sent_back: [request] };
  assert.equal(awaited(kept), false, 'a reply without an edit');
  assert.ok(awaited({ ...kept, sent_back: [request, { ...request, revision: 12 }] }), 'a second request');

  assert.ok(sentBack(kept, 'd1'));
  assert.equal(sentBack(kept, 'd2'), false);
  assert.equal(sentBack({ ...kept, amendments }, 'd1'), false);
});

function run(revision: number, digest: string): Verification {
  return { id: `v${revision}`, revision, candidate_id: `id-${digest}`, digest, count: 1 };
}

function trial(revision: number, stopped = false): Output {
  return { ref: `task@${revision}`, kind: 'trial', digest: 'a', title: '試作', withdrawn: stopped };
}

test('a stopped trial holds back its content, not other versions', () => {
  const verifications = [run(3, 'd1'), run(6, 'd2'), run(9, 'd1')];
  const task = newTask({ verifications, outputs: [trial(4, true), trial(7)] });
  assert.equal(halted(task, 'd1')?.ref, 'task@4');
  assert.equal(halted(task, 'd2'), undefined);
  assert.equal(halted(newTask(), 'd1'), undefined);
  assert.equal(latest(task)?.ref, 'task@7');

  // The latest trial of the same content decides, such as one that a person resumed.
  assert.equal(halted({ ...task, outputs: [trial(4, true), trial(10)] }, 'd1'), undefined);
  assert.equal(halted({ ...task, outputs: [trial(4), trial(10, true)] }, 'd1')?.ref, 'task@10');
  const amended = { ...task, amendments: [{ revision: 5, number: 2, after: '注文を残す' }] };
  assert.equal(halted(amended, 'd1'), undefined, 'stopped under other criteria');
  assert.equal(halted({ ...task, verifications: [] }, 'd3')?.ref, 'task@4', 'unknown content');
  assert.equal(halted({ ...task, outputs: [{ ...trial(4, true), kind: 'page' }] }, 'd1'), undefined);
});

test('the trials of one change belong together only under the same criteria', () => {
  const verifications = [run(3, 'd1'), run(9, 'd2'), run(12, 'd1')];
  const page: Output = { ...trial(14), kind: 'page' };
  const task = newTask({ verifications, outputs: [trial(4), trial(6), trial(10), trial(13), page] });
  const together = (changes: Partial<Task>, output: Output): string[] =>
    sameTrials({ ...task, ...changes }, output).map(({ ref }) => ref);

  for (const revision of [4, 6, 13]) {
    assert.deepEqual(together({}, trial(revision)), ['task@4', 'task@6', 'task@13']);
  }
  assert.deepEqual(together({}, trial(10)), ['task@10'], 'another version');
  assert.deepEqual(together({}, page), ['task@14'], 'another kind of result');
  const amended = { amendments: [{ revision: 5, number: 2, after: '注文を残す' }] };
  assert.deepEqual(together(amended, trial(4)), ['task@4'], 'the earlier criteria');
  assert.deepEqual(together(amended, trial(13)), ['task@6', 'task@13'], 'the current criteria');
  assert.deepEqual(together({ verifications: [] }, trial(4)), ['task@4'], 'unknown content');
});

test('an automatic repair goes on from the published version until a person orders a revision', () => {
  const repair = { decisions: 1, digest: 'd1', conditions_revision: 0, corrections: [] };
  const task = newTask({
    verifications: [run(3, 'd1'), run(9, 'd2')],
    outputs: [trial(4), trial(10)],
    pr_previous: 'e1',
    pr_repairs: [repair],
  });
  assert.equal(repairedTrial(task)?.ref, 'task@4');
  const request = { revision: 2, candidate_id: 'id-d0', digest: 'd0' };
  assert.equal(repairedTrial({ ...task, sent_back: [request] })?.ref, 'task@4', 'an earlier request');

  const others: Record<string, Partial<Task>> = {
    'a revision of a person': { sent_back: [request, { ...request, revision: 6 }] },
    'no repair': { pr_repairs: undefined },
    'published again': { pr_head: 'e2' },
    'never published': { pr_previous: undefined },
    'other criteria': { pr_repairs: [{ ...repair, conditions_revision: 2 }] },
    'unknown content': { verifications: [] },
  };
  for (const [name, changes] of Object.entries(others)) {
    assert.equal(repairedTrial({ ...task, ...changes }), undefined, name);
  }
});

test('a rejection overrules every pass of the same change, but no other decision', () => {
  const record = (id: string, digest: string, changes: Partial<DecisionRecord> = {}): DecisionRecord => ({
    id,
    candidate_id: `id-${digest}`,
    digest,
    inputs: '',
    reports: {},
    judgment: { verdict: 'pass', action: '条件を満たします', responses: [] },
    ...changes,
  });
  const decisions = [
    record('first', 'd1'),
    record('again', 'd1'),
    record('repair', 'd1', { judgment: { verdict: 'change', action: '直します', responses: [] } }),
    record('amended', 'd1', { conditions_revision: 12 }),
    record('other', 'd2'),
  ];
  const overruledBy = (ref: string, mode: Feedback['mode']): string[] => {
    const task = newTask({ decisions, feedback: [{ revision: 20, ref, mode, reason: '' }] });
    return decisions.filter((entry) => overruled(task, entry)).map(({ id }) => id);
  };
  assert.deepEqual(overruledBy('decision-1', 'reject'), ['first', 'again']);
  assert.deepEqual(overruledBy('decision-2', 'reject'), ['first', 'again']);
  assert.deepEqual(overruledBy('decision-4', 'reject'), ['amended']);
  assert.deepEqual(overruledBy('decision-1', 'clear'), []);
});

test('a missing check stays missing for the same version and criteria', () => {
  const task = decide(withVersion(newTask(), 'd1'), { verdict: 'needs_check' });
  assert.ok(lacksCheck(task));
  assert.ok(lacksCheck({ ...task, guidance: '確認しました' }));
  assert.equal(lacksCheck({ ...task, amendments }), false);
  assert.equal(lacksCheck(withVersion(task, 'd2')), false);
  assert.equal(lacksCheck(decide(task)), false);
  assert.equal(lacksCheck(newTask()), false);
});

test('an assessment can be added once the work has ended', () => {
  const record = (verdict: Verdict): DecisionRecord => ({
    id: verdict,
    candidate_id: 'id-d1',
    digest: 'd1',
    inputs: '',
    reports: {},
    judgment: { verdict, action: '次の行動', responses: [] },
  });
  const task = newTask({ state: 'ready', decisions: [record('change'), record('pass')] });
  const entry = (ref: string, changes: Partial<Recollection> = {}): Recollection => {
    return { ref, kind: 'check', title: '', text: '', ...changes };
  };
  const failure = entry(checkRef(4, 1), { exit: 1, diagnostic: 'f1' });
  const cases: [name: string, entry: Recollection, expected: string[]][] = [
    ['a pass', entry('decision-2', { kind: 'decision' }), ['reject']],
    ['a repair', entry('decision-1', { kind: 'decision' }), []],
    ['a failure', failure, ['watch', 'withdraw']],
    ['a clipped failure', { ...failure, truncated: true }, ['withdraw']],
    ['a silent failure', { ...failure, diagnostic: undefined }, ['withdraw']],
    ['a success', { ...failure, exit: 0 }, []],
    ['an answer', entry('answer-plan', { kind: 'answer' }), []],
  ];
  for (const [name, item, expected] of cases) assert.deepEqual(feedbackActions(task, item), expected, name);

  const after = (...modes: Feedback['mode'][]): Task => {
    const feedback = modes.map((mode, i) => ({ revision: i + 5, ref: 'check-4-1', mode, reason: '' }));
    return { ...task, feedback };
  };
  assert.deepEqual(feedbackActions(after('watch'), failure), ['clear', 'withdraw']);
  assert.deepEqual(feedbackActions(after('watch', 'withdraw'), failure), ['clear']);
  assert.deepEqual(feedbackActions(after('withdraw', 'clear'), failure), ['watch', 'withdraw']);
  assert.ok(withdrawn(after('withdraw'), 'check-4-1'));
  assert.equal(withdrawn(after('withdraw', 'clear'), 'check-4-1'), false);
  assert.equal(withdrawn(after('withdraw'), 'check-4-2'), false);

  for (const state of ['queued', 'running', 'stopping', 'cleaning', 'publishing'] as const) {
    assert.deepEqual(feedbackActions({ ...task, state }, failure), [], state);
  }
  assert.deepEqual(feedbackActions({ ...task, active: attempt() }, failure), []);
});

test('parallel work has to match the approved division', () => {
  const brief = { goal: '表示', criteria: [original], approach: ['画面', '集計'], excludes: [], question: '' };
  const parts: Part[] = [{ id: 'p1' }, {}];
  const task = newTask({ brief: { ...brief, parallel: true }, parts });
  assert.ok(validParts(task));
  assert.deepEqual(pendingParts(task), [2]);
  assert.ok(validAssignment({ ...task, active: attempt({ part: 2 }) }));
  assert.equal(validAssignment({ ...task, active: attempt({ part: 1 }) }), false, 'already accepted');
  assert.equal(validAssignment({ ...task, active: attempt({ part: 3 }) }), false);
  assert.equal(validAssignment({ ...task, active: attempt() }), false);

  assert.equal(validParts({ ...task, brief }), false, 'not approved');
  assert.equal(validParts({ ...task, parts: [{}] }), false);
  assert.equal(validParts({ ...task, stage: 'verify' }), false);
  assert.equal(validParts({ ...task, merge: { id: 'm1' } }), false);
  const schedule = { reason: '順に進める', groups: [['画面'], ['集計', '帳票']] };
  const ordered = { ...task, merge: { id: 'm1' }, work_order: { trigger: '依存', schedule, group: 2 } };
  assert.ok(validParts(ordered));
  assert.equal(validParts({ ...ordered, work_order: { ...ordered.work_order, group: 1 } }), false);
});

test('an author can hand back only untouched work', () => {
  assert.ok(canEscalate(newTask()));
  const cases: Record<string, Partial<Task>> = {
    'a version': { candidate: withVersion(newTask(), 'd1').candidate },
    'a repair': { repair: '修正 1' },
    'a planned order': { work_order: { trigger: '依存' } },
    'an earlier plan': { auto_planned: true },
    'reviewers only': { agent_names: { review: 'critic' } },
  };
  for (const [name, change] of Object.entries(cases)) assert.equal(canEscalate(newTask(change)), false, name);
});

test('an early observation needs the verification that it runs next to', () => {
  const spec = { id: 'v1', runtime: 'r1', image: 'worker', stage: 'verify', ttl_seconds: 60 } as const;
  const active = attempt({ spec: { ...spec, id: 'o1', stage: 'observe' }, lens: 'scope', verify_id: 'v1' });
  const task: Task = {
    ...withVersion(newTask(), 'd1'),
    stage: 'verify',
    workspace: { spec, loaded: true, expires: 9 },
    active,
    peers: [attempt({ spec })],
  };
  assert.ok(earlyObserver(task));
  const cases: Record<string, Partial<Task>> = {
    'finished verification': { peers: [] },
    'unconfirmed verification': { peers: [attempt({ spec, confirmed: false })] },
    'another runtime': { peers: [attempt({ spec: { ...spec, runtime: 'r2' } })] },
    'another version': { peers: [attempt({ spec, digest: 'd0' })] },
    'an outdated observer': { active: { ...active, digest: 'd0' } },
    'the proposal of an operation': { active: { ...active, lens: 'counterexample' } },
    'the regular stage': { stage: 'observe' },
    'other criteria': { amendments },
  };
  for (const [name, change] of Object.entries(cases)) {
    assert.equal(earlyObserver({ ...task, ...change }), false, name);
  }
});

test('a cut never splits a character', () => {
  assert.equal(shorten(' 在庫 ', 2), '在庫');
  assert.equal(shorten('在庫𠮷表', 4), '在庫𠮷表');
  assert.equal(shorten('在庫𠮷表示', 4), '在庫𠮷…');
});
