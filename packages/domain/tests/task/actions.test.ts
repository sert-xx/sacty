import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Unmet } from '@sacty/contracts/job';
import type { Stage } from '@sacty/contracts/policy';
import type {
  ActionKind,
  Attempt,
  Output,
  Preparation,
  PullFeed,
  State,
  Task,
  UnmetRecord,
} from '@sacty/contracts/task';

import {
  actions,
  mergedMeanwhile,
  overtaken,
  publishesItself,
  unmetProblem,
  unmetQuestion,
} from '../../src/task.js';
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
const item: Unmet = {
  feature: '在庫API',
  reason: '現在の在庫数が条件に必要',
  done: '画面の表示を確認',
  remaining: '現在の在庫数を照会する',
};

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
  check('timeout', blocked('timeout'), ['retry', 'revise', 'cancel', ...later]);
  for (const code of ['rework_limit', 'unchanged', 'scope', 'planning_question']) {
    check(code, blocked(code), ['revise', 'cancel', ...later]);
  }
  check('no problem', newTask({ state: 'blocked' }), ['retry', 'revise', 'cancel', ...later]);
});

test('without a permission, a task can only be tried again or canceled', () => {
  const stages: Stage[] = ['respond', 'choose', 'plan', 'implement', 'verify', 'observe', 'decide'];
  for (const code of ['revoked', 'unregistered', 'moved', 'forbidden']) {
    for (const stage of stages) check(`${code} ${stage}`, blocked(code, { stage }), ['retry', 'cancel']);
    check(`${code} attempt`, blocked(code, { active: attempt }), ['cleanup']);
  }
  // The name of a problem is no property that every object has.
  check('constructor', blocked('constructor'), ['retry', 'revise', 'cancel', 'amend', 'replan']);
});

test('a proposal is only approved where the change can be made', () => {
  const definition = { url: 'https://git.example/team/context', commit: 'c0', digest: 'd0' };
  const proposal = newTask({ state: 'proposal', stage: 'respond', definition });
  check('without an environment', proposal, ['cancel', 'redirect']);
  check('with an environment', { ...proposal, environment }, ['approve', 'cancel', 'redirect']);
});

test('unmet work waits for a decision about it at every stage', () => {
  const decide: ActionKind[] = ['answer', 'cancel'];
  const cases: [stage: Stage, expected: ActionKind[]][] = [
    ['respond', decide],
    ['plan', decide],
    ['replan', [...decide, 'amend']],
    ['implement', [...decide, 'amend']],
    ['observe', [...decide, 'amend']],
    ['decide', [...decide, 'amend']],
  ];
  for (const [stage, expected] of cases) {
    const unmet = { id: 'attempt', stage, items: [item] };
    check(stage, blocked('unmet', { stage, unmet }), expected);
    // Neither a pause nor a state that should not have been reached opens another way.
    for (const state of ['paused', 'proposal', 'ready', 'approved'] as const) {
      const task = newTask({ state, stage, unmet, github: 'owner/stock' });
      check(`${state} ${stage}`, task, state === 'proposal' ? decide : expected);
    }
    check(`live ${stage}`, blocked('unmet', { stage, unmet, active: attempt }), ['cleanup']);
    check(`running ${stage}`, newTask({ state: 'running', stage, unmet }), ['pause', 'cancel']);
    check(`canceled ${stage}`, newTask({ state: 'canceled', stage, unmet }), []);
  }
  const reviewed = blocked('unmet', {
    stage: 'review',
    agent_names: { review: 'critic' },
    unmet: { id: 'attempt', stage: 'review', items: [item] },
  });
  check('reviewers', reviewed, decide);
});

test('a stop for unmet work names what is missing, and only the question goes on record', () => {
  const second = { feature: '決済API', reason: '金額の確認', done: '', remaining: '請求額を確認する' };
  const record: UnmetRecord = { id: 'attempt', stage: 'respond', items: [item, second] };
  const { code, message } = unmetProblem(record);
  assert.equal(code, 'unmet');
  for (const { feature, remaining } of record.items) {
    assert.ok(message.includes(feature) && message.includes(remaining));
    assert.ok(unmetQuestion(record).includes(`「${feature}」${remaining}`));
  }
  // Nobody has verified what the worker says it has done.
  assert.ok(!unmetQuestion(record).includes(item.done));

  const many = Array.from({ length: 32 }, () => ({ ...item, remaining: '残'.repeat(600) }));
  assert.ok(unmetProblem({ ...record, items: many }).message.length < 1000);
  assert.ok(unmetQuestion({ ...record, items: many }).length < 3000);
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

test('a change that is approved on GitHub can never be approved here as well', () => {
  const first: Partial<Task> = { pr_first: true, github: 'owner/stock', stage: 'decide' };
  const rest: ActionKind[] = ['revise', 'cancel', 'amend', 'replan'];
  check('ready', newTask({ ...first, state: 'ready' }), ['publish', ...rest]);
  const stopped = [{ ...trial, withdrawn: true }];
  check('stopped', newTask({ ...first, state: 'ready', outputs: stopped }), rest);
  // The approval of a proposal is another one, and it stays here.
  check('proposal', newTask({ ...first, state: 'proposal', stage: 'plan' }), ['approve', 'revise', 'cancel']);
  check('publishing', newTask({ ...first, state: 'publishing' }), ['reconcile']);
  for (const pr_status of [undefined, 'open', 'closed', 'changed'] as const) {
    check(`published ${pr_status}`, newTask({ ...first, state: 'published', pr_status }), ['reconcile']);
  }
  check('merged', newTask({ ...first, state: 'published', pr_status: 'merged' }), []);
});

test('only a verified change without a failed publication is published by itself', () => {
  const ready = newTask({ pr_first: true, github: 'owner/stock', state: 'ready', stage: 'decide' });
  assert.equal(publishesItself(ready), true);
  // A new version can follow an earlier publication.
  assert.equal(publishesItself({ ...ready, action_at: 1 }), true);
  const others: Partial<Task>[] = [
    { pr_first: undefined },
    { problem: { code: 'publish', message: '公開できませんでした' } },
    { outputs: [{ ...trial, withdrawn: true }] },
    { unmet: { id: 'attempt', stage: 'decide', items: [item] } },
    { state: 'approved' },
    { state: 'publishing' },
    { state: 'published' },
    { state: 'canceled' },
  ];
  for (const changes of others) {
    assert.equal(publishesItself({ ...ready, ...changes }), false, JSON.stringify(changes));
  }
});

test('a published version is only revised while its pull request is known to be open', () => {
  const published = newTask({
    state: 'published',
    stage: 'decide',
    github: 'owner/stock',
    pr_first: true,
    pr_head: 'e1',
    pr_status: 'open',
  });
  check('open', published, ['reconcile', 'revise']);
  check('closed', { ...published, pr_status: 'closed' }, ['reconcile']);
  check('changed', { ...published, pr_status: 'changed' }, ['reconcile']);
  check('merged', { ...published, pr_status: 'merged' }, []);
  check('unknown status', { ...published, pr_status: undefined }, ['reconcile']);
  check('unknown commit', { ...published, pr_head: undefined }, ['reconcile']);
  const stopped: Partial<Task> = { outputs: [{ ...trial, withdrawn: true }] };
  check('stopped', { ...published, ...stopped }, ['reconcile']);
  check('stopped and closed', { ...published, ...stopped, pr_status: 'closed' }, ['reconcile']);
  check('stopped and merged', { ...published, ...stopped, pr_status: 'merged' }, []);
  check('approved here', { ...published, pr_first: undefined }, []);
});

test('after the merge of the version before, a revision can only be given up', () => {
  const problem = { code: 'previous_merged', message: '前に発行した版の PR がマージ済みです' };
  const first: Partial<Task> = { pr_first: true, github: 'owner/stock', state: 'ready', stage: 'decide' };
  const held = newTask({ ...first, pr_previous: 'e1', problem });
  check('held', held, ['cancel']);
  check('stopped', { ...held, outputs: [{ ...trial, withdrawn: true }] }, ['cancel']);
  assert.deepEqual([overtaken(held), publishesItself(held)], [true, false]);

  // Neither another problem, another method nor a first version says that anything was merged.
  const others: Partial<Task>[] = [
    { problem: { code: 'publish', message: '公開できませんでした' } },
    { problem: undefined },
    { pr_first: undefined },
    { pr_previous: undefined },
    { state: 'canceled' },
  ];
  for (const changes of others) {
    assert.equal(overtaken({ ...held, ...changes }), false, JSON.stringify(changes));
  }
});

test('a merge that is noted while a revision has stopped takes no action away', () => {
  const head = 'e'.repeat(40);
  const feed: PullFeed = { head, status: 'merged', draft: false, ci: 'success', comments: [], partial: false };
  const problem = { code: 'rework_limit', message: '自動修正の上限に達しました' };
  const first: Partial<Task> = { pr_first: true, github: 'owner/stock', state: 'blocked', stage: 'decide' };
  const held = newTask({ ...first, pr_previous: head, problem });
  const noted: Task = { ...held, pr_feed: feed };
  assert.deepEqual([mergedMeanwhile(held), mergedMeanwhile(noted), overtaken(noted)], [false, true, false]);
  assert.deepEqual(actions(noted), actions(held));
  // It stays known, whatever a person makes of the revision.
  for (const state of ['queued', 'canceled'] as const) assert.equal(mergedMeanwhile({ ...noted, state }), true);

  // Neither the merge of another commit nor a published version says that about a revision.
  const others: Partial<Task>[] = [
    { pr_feed: { ...feed, head: 'f'.repeat(40) } },
    { pr_feed: { ...feed, status: 'closed' } },
    { pr_first: undefined },
    { pr_previous: undefined },
    { pr_head: head },
    { state: 'published' },
  ];
  for (const changes of others) {
    assert.equal(mergedMeanwhile({ ...noted, ...changes }), false, JSON.stringify(changes));
  }
});

test('an unconfirmed page write stops every other action', () => {
  const task = newTask({
    state: 'delivered',
    stage: 'respond',
    page_pending: { target: 'docs', ref: 'task@8', revision: 9, preview: 'p1', edition: 'e1' },
  });
  check('interrupted', task, []);
});
