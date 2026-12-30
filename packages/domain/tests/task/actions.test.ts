import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Stage } from '@sacty/contracts/policy';
import type { ActionKind, Attempt, Output, Preparation, State, Task } from '@sacty/contracts/task';

import { actions } from '../../src/task.js';
import { newTask } from './support.js';

const attempt: Attempt = {
  spec: { id: 'attempt', image: 'worker', stage: 'verify', ttl_seconds: 60 },
  digest: 'd1',
  started: 1,
  deadline: 2,
  created: true,
  confirmed: true,
  dispatched: true,
};
const environment: Preparation = {
  name: 'node',
  image: 'worker',
  reason: '依頼時の指定',
  survey: { commit: 'b0', files: 1, bytes: 1, tests: 0 },
};
const trial: Output = { ref: 'task@8', kind: 'trial', digest: 'a1', title: '検証済み' };

const blocked = (code: string, changes: Partial<Task> = {}): Task =>
  newTask({ state: 'blocked', problem: { code, message: '停止の理由' }, ...changes });

function check(name: string, task: Task, expected: ActionKind[]): void {
  assert.deepEqual(actions(task), expected, name);
}

test('each state offers only the actions that can continue it', () => {
  const cases: [state: State, stage: Stage, expected: ActionKind[]][] = [
    ['queued', 'implement', ['pause', 'cancel']],
    ['running', 'implement', ['pause', 'cancel']],
    ['stopping', 'implement', []],
    ['cleaning', 'implement', []],
    ['paused', 'implement', ['resume', 'cancel', 'amend', 'replan']],
    ['paused', 'plan', ['resume', 'cancel']],
    ['proposal', 'plan', ['approve', 'revise', 'cancel']],
    ['proposal', 'respond', ['approve', 'cancel', 'redirect']],
    ['ready', 'decide', ['accept', 'revise', 'cancel', 'amend', 'replan']],
    ['approved', 'decide', ['revise', 'cancel', 'amend', 'replan']],
    ['publishing', 'decide', ['reconcile']],
    ['published', 'decide', []],
    ['delivered', 'respond', ['redirect']],
    ['delivered', 'verify', []],
    ['canceled', 'implement', []],
  ];
  for (const [state, stage, expected] of cases) check(`${state} ${stage}`, newTask({ state, stage }), expected);
  const published = newTask({ state: 'approved', stage: 'decide', github: 'owner/stock' });
  check('with a repository', published, ['publish', 'revise', 'cancel', 'amend', 'replan']);
});

test('a problem determines how a blocked task continues', () => {
  const later: ActionKind[] = ['amend', 'replan'];
  check('snapshot', blocked('snapshot'), ['retry', 'cancel']);
  check('reference', blocked('reference'), ['retry', 'cancel', 'amend']);
  check('unsure', blocked('unsure'), ['answer', 'revise', 'cancel', 'amend']);
  check('needs_check', blocked('needs_check'), ['recheck', 'revise', 'cancel', 'amend']);
  check('revoked', blocked('revoked'), ['retry', 'revise', 'cancel', 'amend']);
  check('timeout', blocked('timeout'), ['retry', 'revise', 'cancel', ...later]);
  for (const code of ['rework_limit', 'unchanged', 'scope', 'planning_question']) {
    check(code, blocked(code), ['revise', 'cancel', ...later]);
  }
  check('no problem', newTask({ state: 'blocked' }), ['retry', 'revise', 'cancel', ...later]);
});

test('unfinished work limits a blocked task', () => {
  check('live attempt', blocked('timeout', { active: attempt }), ['cleanup']);
  check('consultation', blocked('timeout', { stage: 'respond' }), ['retry', 'cancel', 'redirect']);
  check('lost consultation', blocked('snapshot', { stage: 'respond' }), ['retry', 'cancel']);
  check('inspection', blocked('timeout', { stage: 'verify', inspecting: true }), ['retry', 'cancel']);
  check('no image', blocked('environment', { environment }), ['retry', 'cancel', 'amend', 'replan']);
  const resolved = { ...environment, resolved: { reference: 'worker', id: 'sha256:1' } };
  const baseline = blocked('timeout', { stage: 'verify', environment: { ...resolved, checking: true } });
  check('baseline', baseline, ['retry', 'cancel', 'amend']);
  const prepared = blocked('timeout', { environment: resolved });
  check('image', prepared, ['retry', 'revise', 'cancel', 'amend', 'replan']);
});

test('an amendment needs an orchestrator, stated criteria and no running work', () => {
  const ready = newTask({ state: 'ready', stage: 'decide' });
  const basic: ActionKind[] = ['accept', 'revise', 'cancel'];
  check('reviewers', { ...ready, agent_names: { review: 'critic' } }, basic);
  check('running peer', { ...ready, peers: [attempt] }, basic);
  check('no criteria', { ...ready, input: { ...ready.input, criteria: [] } }, basic);
  check('ordered repair', { ...ready, direct_amendment: 'd1' }, [...basic, 'amend']);
  check('approved repair', { ...ready, amend_request: 'd1' }, [...basic, 'amend']);
});

test('a stopped trial can neither be accepted nor published', () => {
  const stopped = [{ ...trial, withdrawn: true }];
  const rest: ActionKind[] = ['revise', 'cancel', 'amend', 'replan'];
  check('ready', newTask({ state: 'ready', stage: 'decide', outputs: stopped }), rest);
  const approved = newTask({ state: 'approved', stage: 'decide', github: 'owner/stock', outputs: stopped });
  check('approved', approved, rest);
  // Only the last result belongs to the current version.
  check('resumed', { ...approved, outputs: [...stopped, trial] }, ['publish', ...rest]);
});

test('an unconfirmed page write stops every other action', () => {
  const task = newTask({
    state: 'delivered',
    stage: 'respond',
    page_pending: { target: 'docs', ref: 'task@8', revision: 9, preview: 'p1', edition: 'e1' },
  });
  check('interrupted', task, []);
});
