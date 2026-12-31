import assert from 'node:assert/strict';
import test from 'node:test';

import { digest, sha256 } from '@sacty/contracts/digest';
import type { Problem } from '@sacty/contracts/job';
import { counterexample, type Brief } from '@sacty/contracts/policy';
import { StoreError } from '@sacty/contracts/store';
import type { BehaviorRun, Pinned, PullReview, Space, Task, UnmetRecord } from '@sacty/contracts/task';
import type { Delta } from '@sacty/contracts/worktree';
import { unmetProblem } from '@sacty/domain/task';

import { ApplicationError } from '../src/errors.js';
import {
  beginPlan,
  checkpoint,
  finish,
  hold,
  postpone,
  problem,
  recordRun,
  revoke,
  settle,
} from '../src/transitions.js';
import { attempt, pinned } from './engine/step-support.js';
import { newTask } from './support.js';

const invalid: Problem = { code: 'invalid_output', message: '応答の形式が違います。' };
const timeout: Problem = { code: 'timeout', message: '時間内に終わりませんでした。' };
const earlier: Problem = { code: 'cli', message: '前の観点を確認できませんでした。' };
const brief: Brief = {
  goal: '在庫がない商品も表示する',
  criteria: ['在庫がなければ 0 を表示する'],
  approach: ['表示を直す', '試験を足す'],
  excludes: [],
  question: '',
  parallel: true,
};
const workspace: Space = {
  spec: { id: 'e'.repeat(32), image: 'worker', stage: 'verify', ttl_seconds: 180 },
  loaded: true,
  expires: 1_000_000,
};
const started: BehaviorRun = {
  candidate_id: 'edit',
  digest: 'version',
  scope: 'scope',
  binding: 'binding',
  image: 'worker',
};

function running(changes: Partial<Task> = {}): Task {
  return {
    ...newTask({ state: 'running' }),
    revision: 4,
    created: 1,
    updated: 1,
    active: attempt('a'),
    ...changes,
  };
}

/** The outcome of a failed attempt. The task that was read has to stay as it was. */
function failed(task: Task, failure: Problem): { next: Task; kind: string } {
  const before = structuredClone(task);
  const { next, change } = problem(task, failure);
  assert.deepEqual(task, before);
  return { next, kind: change.event.kind };
}

test('a state is only entered once the attempt has been removed', () => {
  const event = { kind: 'verified', detail: '' };
  const { next } = finish(running({ active: attempt('a', { faults: 2, not_before: 5 }) }), 'ready', event);
  assert.deepEqual([next.state, next.after], ['cleaning', 'ready']);
  assert.deepEqual(next.active, attempt('a'));

  const idle = finish(running({ active: undefined }), 'ready', event).next;
  assert.deepEqual([idle.state, idle.after], ['ready', undefined]);
});

test('a task with unmet work stops for a person instead of entering any other state', () => {
  const unmet: UnmetRecord = {
    id: 'b'.repeat(32),
    stage: 'observe',
    items: [{ feature: '在庫API', reason: '最新の値が必要', done: '', remaining: '現在の在庫数を照会する' }],
  };
  const event = { kind: 'verified', detail: '' };
  for (const state of ['queued', 'proposal', 'ready', 'delivered', 'blocked'] as const) {
    const { next } = finish(running({ unmet, problem: earlier }), state, event);
    assert.deepEqual([next.state, next.after, next.unmet], ['cleaning', 'blocked', unmet], state);
    assert.deepEqual(next.problem, unmetProblem(unmet), state);
    const idle = finish(running({ unmet, active: undefined }), state, event).next;
    assert.deepEqual([idle.state, idle.problem?.code], ['blocked', 'unmet'], state);
  }

  // Work that still runs is finished first. Nothing may conclude the task meanwhile.
  const peers = [attempt('b')];
  assert.equal(finish(running({ unmet, peers }), 'queued', event).next.after, 'queued');
  assert.equal(finish(running({ unmet, peers }), 'ready', event).next.after, 'blocked');
  // Not even a reply that is usually requested again starts another attempt.
  assert.equal(failed(running({ unmet }), invalid).next.after, 'blocked');
});

test('an unusable reply is requested once more, every other failure stops the task', () => {
  const first = failed(running(), invalid);
  assert.deepEqual([first.next.after, first.kind, first.next.retries], ['queued', 'retry_output', 1]);
  assert.deepEqual(first.next.problem, invalid);

  const second = failed(first.next, invalid);
  assert.deepEqual([second.next.after, second.kind], ['blocked', 'invalid_output']);
  assert.deepEqual(second.next.problem, invalid);

  const { next, kind } = failed(running(), timeout);
  assert.deepEqual([next.after, kind, next.retries], ['blocked', 'timeout', 0]);
});

test('an author repeats only the own part, and the others may finish', () => {
  const group: Partial<Task> = {
    stage: 'implement',
    brief,
    active: attempt('a', { part: 1 }),
    peers: [attempt('b', { part: 2 })],
  };
  const first = failed(running({ ...group, parts: [{}, {}] }), invalid);
  assert.deepEqual([first.next.after, first.kind, first.next.retries], ['queued', 'retry_output', 0]);
  assert.deepEqual(first.next.parts, [{ retry: invalid.message }, {}]);

  const repeated = { ...group, parts: [{ retry: '前の理由' }, {}] };
  const second = failed(running(repeated), invalid);
  assert.deepEqual([second.next.after, second.kind], ['queued', 'invalid_output']);
  assert.deepEqual([second.next.problem, second.next.deferred_problem], [undefined, invalid]);

  const last = failed(running({ ...repeated, peers: [] }), invalid);
  assert.deepEqual([last.next.after, last.next.problem], ['blocked', invalid]);
  // Another attempt would only run out of time again.
  assert.equal(failed(running({ ...group, parts: [{}, {}] }), timeout).next.after, 'blocked');
});

test('an observer repeats only the own lens, and the others may finish', () => {
  const group: Partial<Task> = {
    stage: 'observe',
    active: attempt('a', { lens: 'scope' }),
    peers: [attempt('b', { lens: 'acceptance' })],
  };
  for (const failure of [invalid, timeout]) {
    const first = failed(running(group), failure);
    assert.deepEqual([first.next.after, first.kind], ['queued', 'retry_observer']);
    assert.deepEqual(first.next.observer_retries, { scope: failure.message });

    const repeated = { ...group, observer_retries: { scope: '前の理由' } };
    const second = failed(running(repeated), failure);
    assert.deepEqual([second.next.after, second.kind], ['queued', failure.code]);
    assert.deepEqual([second.next.problem, second.next.deferred_problem], [undefined, failure]);

    const last = failed(running({ ...repeated, peers: [] }), failure);
    assert.deepEqual([last.next.after, last.next.problem], ['blocked', failure]);
  }
});

test('without a proposed operation, the decision goes on and names the gap', () => {
  const task = running({
    stage: 'observe',
    active: attempt('a', { lens: counterexample }),
    measuring: started,
    observer_retries: { [counterexample]: '前の理由' },
  });
  const { next, kind } = failed(task, invalid);
  assert.deepEqual([next.after, kind, next.stage], ['queued', 'operation_unavailable', 'decide']);
  assert.deepEqual([next.measuring, next.problem, next.observer_retries], [undefined, undefined, {}]);
  assert.deepEqual(
    next.behavior?.map(({ id, status }) => [id, status]),
    [['a'.repeat(32), 'no_input']],
  );
});

test('a failed verification drops early reports, but a measurement can still go on', () => {
  const observed: Partial<Task> = { stage: 'verify', reports: {}, observation_seal: 'seal', workspace };
  const verifying = failed(running({ ...observed, peers: [attempt('b', { lens: 'scope' })] }), timeout).next;
  assert.deepEqual([verifying.reports, verifying.observation_seal], [undefined, undefined]);
  assert.equal(verifying.workspace?.retire, true);

  const measuring = failed(running({ ...observed, measuring: started }), invalid);
  assert.deepEqual([measuring.next.after, measuring.kind], ['queued', 'retry_output']);
  assert.deepEqual([measuring.next.reports, measuring.next.measuring], [{}, started]);
  assert.equal(measuring.next.workspace?.retire, undefined);
});

test('only what concerns the reply becomes a problem of the task', () => {
  const task = running();
  const cases = [
    { error: new ApplicationError('snapshot'), code: 'snapshot', after: 'blocked' },
    { error: new ApplicationError('sharing'), code: 'reference', after: 'blocked' },
    { error: new ApplicationError('invalid', '形式が違います'), code: 'invalid_output', after: 'queued' },
  ];
  for (const { error, code, after } of cases) {
    const { next } = settle(task, error);
    assert.deepEqual([next.after, next.problem], [after, { code, message: `${error.message}。` }]);
  }

  const others = [
    new StoreError('database'),
    new ApplicationError('scope'),
    new ApplicationError('settings'),
    new DOMException('中断しました', 'AbortError'),
    new TypeError('誤り'),
  ];
  for (const error of others) {
    assert.throws(
      () => settle(task, error),
      (thrown) => thrown === error,
    );
  }
});

test('without its fixed inputs, a task keeps the environment that has to be removed', () => {
  const cases: { changes: Partial<Task>; settings?: Pinned; expected: [string, string | undefined] }[] = [
    { changes: { workspace }, settings: pinned, expected: ['cleaning', 'blocked'] },
    { changes: { workspace }, expected: ['blocked', 'blocked'] },
    { changes: { workspace, active: undefined }, settings: pinned, expected: ['cleaning', 'blocked'] },
    { changes: {}, settings: pinned, expected: ['blocked', 'blocked'] },
    { changes: { active: undefined }, settings: pinned, expected: ['blocked', undefined] },
  ];
  for (const { changes, settings, expected } of cases) {
    const { next, change } = hold(running(changes), settings);
    assert.deepEqual([next.state, next.after], expected);
    assert.deepEqual([next.problem?.code, change.event.kind], ['snapshot', 'snapshot']);
    if (changes.workspace !== undefined) assert.ok(next.active);
  }

  // A person has already decided how this one ends.
  const { next } = hold(running({ workspace, state: 'cleaning', after: 'canceled' }), pinned);
  assert.deepEqual([next.state, next.after, next.problem], ['blocked', 'canceled', undefined]);

  const idle = revoke(running({ workspace, active: undefined })).next;
  assert.deepEqual([idle.state, idle.after, idle.problem?.code], ['cleaning', 'blocked', 'revoked']);
  assert.deepEqual(idle.active?.spec, workspace.spec);
});

test('a review after the publication ends without its fixed inputs, and the version stays published', () => {
  const pr_review: PullReview = {
    head: 'c'.repeat(40),
    round: 1,
    phase: 'observing',
    summary: '',
    seen: [],
    comments: [],
    ci: 'none',
  };
  const reviewing: Partial<Task> = { stage: 'observe', pr_review };
  const cases: { changes: Partial<Task>; settings?: Pinned; expected: [string, string | undefined] }[] = [
    { changes: { workspace }, settings: pinned, expected: ['cleaning', 'published'] },
    { changes: { active: undefined, workspace }, settings: pinned, expected: ['cleaning', 'published'] },
    // Nobody knows where the environment is, so a person has to start the removal.
    { changes: {}, expected: ['blocked', 'published'] },
    { changes: { active: undefined }, expected: ['published', undefined] },
  ];
  for (const { changes, settings, expected } of cases) {
    const { next } = hold(running({ ...reviewing, ...changes }), settings);
    assert.deepEqual([next.state, next.after], expected);
    assert.deepEqual([next.pr_review?.phase, next.stage], ['incomplete', 'decide']);
    // Only an attempt whose record is still open needs the reason.
    assert.equal(next.problem?.code, next.active === undefined ? undefined : 'snapshot');
  }

  // Once a repair has started, a failure concerns the task again.
  const applied = running({ pr_review: { ...pr_review, phase: 'applied' } });
  const { next } = failed(applied, earlier);
  assert.deepEqual([next.after, next.problem, next.pr_review?.phase], ['blocked', earlier, 'applied']);
});

test('the first problem that waits for the verification is the one that is reported', () => {
  const task = running({ stage: 'verify', active: attempt('a', { lens: 'scope' }) });
  assert.deepEqual(postpone(task, invalid).next.deferred_problem, invalid);
  const { next, change } = postpone({ ...task, deferred_problem: earlier }, invalid);
  assert.deepEqual(next.deferred_problem, earlier);
  assert.deepEqual([next.after, next.problem], ['queued', undefined]);
  assert.equal(change.event.kind, 'observation_unavailable');
});

test('each step of a comparison is stored before the next one starts', () => {
  const event = { kind: 'measured', detail: '' };
  const proposed: BehaviorRun = { ...started, id: 'propose', probe_id: 'propose', input: '{"qty":2}' };
  const task = running({ stage: 'observe', measuring: started, retries: 1, problem: invalid });
  const step = recordRun(task, proposed, event);
  assert.deepEqual([step.next.stage, step.next.retries, step.next.problem], ['verify', 0, undefined]);
  assert.deepEqual([step.next.measuring, step.next.behavior], [proposed, undefined]);
  const [stored] = step.change.objects ?? [];
  assert.equal(stored.name, 'behavior/propose');
  assert.equal(sha256(stored.data), digest(proposed));

  const finished: BehaviorRun = { ...proposed, id: 'measure', status: 'unknown' };
  const { next } = recordRun(step.next, finished, event);
  assert.deepEqual([next.stage, next.measuring, next.behavior], ['decide', undefined, [finished]]);
  assert.throws(() => recordRun(task, started, event), TypeError);
});

test('another plan continues from the merged work and nothing else', () => {
  const next = running({ parts: [{ id: 'a' }, {}], reports: {}, problem: invalid, retries: 1 });
  const delta: Delta = { 'src/stock.ts': { data: 'MA==' } };
  const stored = checkpoint(next, 'merge', delta, '型'.repeat(700));
  assert.equal(stored.name, 'merge/merge');
  assert.equal(sha256(stored.data), next.merge?.digest);
  assert.equal(next.merge?.summary?.length, 600);

  beginPlan(next, ' 型の\n 変更 ');
  assert.deepEqual(next.work_order, { trigger: '型の 変更', completed: next.merge?.summary });
  assert.deepEqual([next.stage, next.retries, next.merge?.id], ['replan', 0, 'merge']);
  assert.deepEqual([next.parts, next.reports, next.problem], [undefined, undefined, undefined]);
});
