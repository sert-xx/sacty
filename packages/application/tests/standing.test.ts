import assert from 'node:assert/strict';
import test from 'node:test';

import type {
  Attempt,
  Output,
  PullComment,
  PullFeed,
  PullReview,
  State,
  Task,
  UnmetRecord,
} from '@sacty/contracts/task';

import { keyOf } from '../src/pulls/posts.js';
import { standingOf } from '../src/records/standing.js';
import { newTask } from './support.js';

const now = 1_000_000;
const attempt: Attempt = {
  spec: { id: 'attempt', image: 'worker', stage: 'verify', ttl_seconds: 60 },
  digest: 'd1',
  started: 1,
  deadline: 2,
  created: true,
  confirmed: true,
  dispatched: true,
};
const trial: Output = { ref: 'task@8', kind: 'trial', digest: 'a1', title: '検証済み' };
const stopped = [{ ...trial, withdrawn: true }];
const unmet: UnmetRecord = {
  id: 'attempt',
  stage: 'implement',
  items: [{ feature: '在庫API', reason: '条件に必要', done: '', remaining: '在庫数を照会する' }],
};

/** As "group code", so that a failure is easy to read. */
function standing(changes: Partial<Task>): string {
  const task: Task = { ...newTask({ stage: 'decide' }), revision: 9, created: 1, updated: 1, ...changes };
  const { code, group } = standingOf(task, now);
  return `${group} ${code}`;
}

function check(cases: readonly [expected: string, changes: Partial<Task>][]): void {
  for (const [expected, changes] of cases) assert.equal(standing(changes), expected, JSON.stringify(changes));
}

const blocked = (code: string, changes: Partial<Task> = {}): Partial<Task> => ({
  state: 'blocked',
  problem: { code, message: '停止の理由' },
  ...changes,
});

test('work, results and canceled requests are never mixed with what waits for a person', () => {
  for (const state of ['queued', 'running', 'cleaning', 'stopping'] as const) {
    assert.equal(standing({ state }), 'active working', state);
  }
  check([
    ['attention paused', { state: 'paused' }],
    ['result delivered', { state: 'delivered', stage: 'respond' }],
    ['closed canceled', { state: 'canceled' }],
    ['attention page_unconfirmed', { state: 'delivered', page_pending: {} as Task['page_pending'] }],
    ['attention unknown', { state: 'archived' as State }],
  ]);
});

test('the reason of a stop tells what a person has to do', () => {
  check([
    ['attention question', blocked('unsure')],
    ['attention question', blocked('planning_question', { stage: 'plan' })],
    ['attention needs_check', blocked('needs_check')],
    ['attention direction', blocked('rework_limit')],
    ['attention direction', blocked('unchanged')],
    ['attention failed', blocked('timeout')],
    ['attention failed', blocked('environment', { stage: 'choose' })],
    ['attention permission', blocked('revoked')],
    ['attention cleanup', blocked('revoked', { active: attempt })],
    ['attention cleanup', blocked('timeout', { active: attempt })],
    ['attention unmet', blocked('unmet', { unmet })],
    ['attention unmet', { state: 'paused', unmet }],
    ['attention unmet', { state: 'proposal', unmet }],
    ['attention unmet', { state: 'ready', unmet }],
  ]);
});

test('a proposal that cannot be approved here does not ask for it', () => {
  const definition = { url: 'https://git.example/team/context', commit: 'c0', digest: 'd0' };
  check([
    ['attention proposal', { state: 'proposal', stage: 'plan' }],
    ['attention proposal', { state: 'proposal', stage: 'respond' }],
    ['attention proposal_only', { state: 'proposal', stage: 'respond', definition }],
  ]);
});

test('an approval here is told apart from one on GitHub', () => {
  const problem = { code: 'publish', message: '公開できません' };
  const first = { pr_first: true, github: 'example/stock' } as const;
  check([
    ['attention change_ready', { state: 'ready' }],
    ['result approved', { state: 'approved' }],
    ['attention publish_failed', { state: 'approved', problem }],
    ['attention held', { state: 'ready', outputs: stopped }],
    ['attention held', { state: 'approved', outputs: stopped }],
    // Nobody follows this pull request, so it never looks merged.
    ['result published', { state: 'published' }],
    ['active publishing', { ...first, state: 'ready' }],
    ['attention publish_failed', { ...first, state: 'ready', problem }],
    ['attention held', { ...first, state: 'ready', outputs: stopped }],
  ]);
});

test('a publication without an outcome only counts as running for a while', () => {
  const problem = { code: 'publish_unconfirmed', message: '確認できません' };
  check([
    ['active publishing', { state: 'publishing', action_at: now - 179_999 }],
    ['attention publish_unconfirmed', { state: 'publishing', action_at: now - 180_000 }],
    ['attention publish_unconfirmed', { state: 'publishing' }],
    ['attention publish_unconfirmed', { state: 'publishing', action_at: now, problem }],
  ]);
});

const head = 'c0ffee1';
const published: Partial<Task> = {
  state: 'published',
  github: 'example/stock',
  pr_first: true,
  published_url: 'https://github.com/example/stock/pull/7',
  pr_head: head,
  pr_status: 'open',
};
const reading: PullFeed = { head, status: 'open', draft: true, ci: 'success', comments: [], partial: false };
const reviewed: PullReview = {
  head,
  round: 1,
  phase: 'clear',
  summary: '',
  seen: [],
  comments: [],
  ci: 'success',
};

const comment: PullComment = {
  id: 'post-1',
  kind: 'review',
  author: 'dev',
  body: '在庫が負の値になります',
  url: 'https://github.com/example/stock/pull/7#pullrequestreview-1',
  updated_at: '2026-01-02T03:04:05Z',
  head,
  trusted: true,
};
const request: PullComment = { ...comment, request_changes: true };
/** Whether a source is stopped is not part of the task. */
const sourced: Partial<Task> = { input: { ...newTask().input, from: ['origin@1'] } };

/** An open pull request with a review of its version, unless there is `none`. */
function open(
  feed: Partial<PullFeed> = {},
  phase: PullReview['phase'] | 'none' = 'clear',
  changes: Partial<Task> = {},
): Partial<Task> {
  const review = phase === 'none' ? {} : { pr_review: { ...reviewed, phase } };
  return { ...published, pr_feed: { ...reading, ...feed }, ...review, ...changes };
}

test('only the merge of the published version is a result', () => {
  check([
    ['active pull_created', published],
    ['active pull_created', { ...published, pr_head: undefined, pr_status: undefined }],
    ['result merged', { ...open(), pr_status: 'merged' }],
    // A merge is a fact, whatever a person has said about the version.
    ['result merged', { ...open(), pr_status: 'merged', outputs: stopped }],
    ['attention pull_changed', { ...open(), pr_status: 'changed' }],
    // Nobody has to act on it, and it is no success either.
    ['closed pull_closed', { ...open(), pr_status: 'closed' }],
    ['closed pull_closed', { ...open(), pr_status: 'closed', outputs: stopped }],
    ['attention pull_unconfirmed', { ...open(), pr_status: 'locked' as Task['pr_status'] }],
    ['attention pull_unconfirmed', { ...open(), pr_watch_failed: true }],
    ['attention pull_unconfirmed', open({ status: 'closed' })],
    ['attention held', { ...open(), outputs: stopped }],
  ]);
});

test('a reading or a review of another version says nothing about the published one', () => {
  const other = { ...reviewed, head: 'c0ffee0' };
  check([
    ['active pull_created', open({ head: 'c0ffee0' })],
    ['active pull_created', open({}, 'none', { pr_review: other })],
    ['attention pull_unreviewed', open({}, 'none', { ...sourced, pr_review: other })],
  ]);
});

test('until the first review of a version begins, a person is only told if it may not begin', () => {
  check([
    ['active pull_created', open({}, 'none')],
    ['active pull_created', open({ ci: 'failure', partial: true, comments: [request] }, 'none')],
    ['attention pull_undrafted', open({ draft: false }, 'none')],
    ['attention pull_unreviewed', open({}, 'none', sourced)],
    ['attention ci_failed', open({ ci: 'failure' }, 'none', sourced)],
    ['attention pull_unconfirmed', open({}, 'none', { pr_watch_failed: true })],
    ['attention held', open({}, 'none', { outputs: stopped })],
  ]);
});

test('a clear review does not hide what people have written besides it', () => {
  const seen = { pr_review: { ...reviewed, seen: [keyOf(comment)] } };
  check([
    ['attention pull_attention', open({ comments: [request] })],
    ['attention pull_attention', open({ comments: [comment] })],
    ['attention pull_attention', open({ comments: [request] }, 'clear', sourced)],
    ['attention pull_attention', open({ ci: 'pending', comments: [request] })],
    // About the version before, or about a place that has changed since.
    ['attention pull_attention', open({ comments: [{ ...request, head: 'c0ffee0' }] })],
    ['attention pull_attention', open({ comments: [{ ...request, outdated: true }] })],
    // An edit after the review gives the same post a new content.
    ['attention pull_attention', open({ comments: [{ ...comment, body: '別の指摘' }] }, 'clear', seen)],
    ['attention pull_ready', open({ comments: [comment] }, 'clear', seen)],
    ['attention pull_ready', open({ comments: [{ ...comment, head: 'c0ffee0' }] })],
    ['attention pull_ready', open({ comments: [{ ...request, trusted: false }] })],
    ['attention pull_undrafted', open({ draft: false, comments: [request] })],
  ]);
});

test('an open pull request is only ready if nothing is failed, missing or unknown', () => {
  check([
    ['attention pull_ready', open()],
    ['attention ci_failed', open({ ci: 'failure' })],
    ['attention ci_pending', open({ ci: 'pending' })],
    ['attention ci_unknown', open({ ci: 'unknown' })],
    ['attention ci_none', open({ ci: 'none' })],
    ['attention ci_unknown', open({ ci: 'skipped' as PullFeed['ci'] })],
    ['attention posts_unconfirmed', open({ partial: true })],
    ['attention pull_undrafted', open({ draft: false })],
    ['attention pull_attention', open({}, 'attention')],
    ['attention pull_attention', open({}, 'applied')],
    ['attention review_incomplete', open({}, 'incomplete')],
    ['attention review_incomplete', open({}, 'later' as PullReview['phase'])],
    ['attention ci_failed', open({ ci: 'failure', draft: false }, 'attention')],
  ]);
});

test('a proposed repair only counts as work if it starts by itself', () => {
  check([
    ['active pull_fix', open({}, 'fix')],
    ['active pull_fix', open({ ci: 'failure' }, 'fix')],
    ['attention pull_fix', open({ draft: false }, 'fix')],
    ['attention pull_fix', open({ partial: true }, 'fix')],
    ['attention pull_fix', open({ ci: 'unknown' }, 'fix')],
    ['attention pull_fix', open({}, 'fix', { reworks: 2 })],
    ['attention pull_fix', open({}, 'fix', sourced)],
  ]);
});

test('a review leaves the pull request as it is, and a revision replaces its version later', () => {
  const revising = { ...published, pr_head: undefined, pr_status: undefined, pr_previous: head };
  const merged = { pr_feed: { ...reading, status: 'merged' } } as const;
  const overtaken = { code: 'previous_merged', message: 'マージ済みです' };
  for (const state of ['queued', 'running', 'cleaning'] as const) {
    const review = { ...reviewed, phase: 'observing' } as const;
    assert.equal(standing({ ...published, state, pr_review: review }), 'active pull_reviewing', state);
    assert.equal(standing({ ...revising, state }), 'active revising', state);
    // A retry goes on, but the pull request can no longer take its result.
    assert.equal(standing({ ...revising, ...merged, state }), 'active previous_merged', state);
  }
  check([
    ['active publishing', { ...revising, state: 'ready' }],
    ['active previous_merged', { ...revising, ...merged, state: 'ready' }],
    ['active previous_merged', { ...revising, ...merged, state: 'publishing', action_at: now }],
    ['attention publish_unconfirmed', { ...revising, ...merged, state: 'publishing' }],
    ['attention failed', { ...revising, ...blocked('timeout') }],
    ['attention previous_merged', { ...revising, ...blocked('timeout'), ...merged }],
    ['attention previous_merged', { ...revising, state: 'paused', ...merged }],
    ['attention previous_merged', { ...revising, state: 'ready', problem: overtaken }],
    ['closed canceled', { ...revising, state: 'canceled', ...merged }],
  ]);
});
