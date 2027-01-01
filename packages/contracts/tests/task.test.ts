import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Config, ContextVersion, DefaultsInput, Environment, Project } from '../src/config.js';
import type { Choice, Manifest, PullReviewInput, Source } from '../src/job.js';
import { parseJson } from '../src/json.js';
import type { ProjectDefinition, TargetDefinition } from '../src/project.js';
import {
  ActionKind,
  BehaviorStatus,
  BehaviorTrend,
  FeedbackMode,
  ItemUse,
  OutputKind,
  SelectionMethod,
  State,
  TaskMode,
  TrialStatus,
  type Action,
  type ContextMaterial,
  type NewInput,
  type Pinned,
  type PinnedProject,
  type Preparation,
  type ProjectPreview,
  type PublicLayer,
  type PullComment,
  type PullFeed,
  type PullRequestStatus,
  type PullReview,
  type RegisteredProject,
  type Task,
} from '../src/task.js';

// Clients and stored records use these values. The lists are spelled out so
// that a renamed value fails here instead of in a running task.
test('task enumerations keep their wire values', () => {
  const cases: [Record<string, string>, string[]][] = [
    [
      State,
      [
        'coordinating',
        'queued',
        'running',
        'cleaning',
        'stopping',
        'paused',
        'blocked',
        'proposal',
        'ready',
        'approved',
        'publishing',
        'published',
        'delivered',
        'canceled',
      ],
    ],
    [
      TaskMode,
      ['ask', 'research', 'epic', 'research-epic', 'page', 'inspect', 'plan', 'quick', 'auto', 'prepare'],
    ],
    [
      ActionKind,
      [
        'pause',
        'resume',
        'cancel',
        'approve',
        'revise',
        'accept',
        'publish',
        'reconcile',
        'cleanup',
        'retry',
        'answer',
        'recheck',
        'redirect',
        'amend',
        'replan',
      ],
    ],
    [FeedbackMode, ['watch', 'withdraw', 'reject', 'clear']],
    [OutputKind, ['trial', 'inspect', 'page', 'plan', 'research-epic', 'epic', 'research']],
    [TrialStatus, ['verified', 'check_failed', 'changes_requested']],
    [BehaviorStatus, ['same', 'different', 'unknown', 'unstable_base', 'skipped', 'no_input']],
    [BehaviorTrend, ['unchanged', 'changed', 'returned']],
    [SelectionMethod, ['requested', 'single', 'rule', 'agent']],
    [ItemUse, ['adopted', 'replaced', 'removed', 'refused', 'shadowed']],
  ];
  for (const [values, expected] of cases) assert.deepEqual(Object.values(values), expected);
});

// The type check rejects this record if an optional field becomes required.
test('a task needs only the fields that are always stored', () => {
  const task: Task = {
    id: '0123456789abcdef0123456789abcdef',
    revision: 1,
    created: 1_700_000_000_000,
    updated: 1_700_000_000_000,
    input: {
      project: 'app',
      title: '在庫を表示する',
      request: '',
      mode: TaskMode.ask,
      context: 'base',
      backend: 'local',
      lenses: ['acceptance', 'scope', 'maintenance'],
    },
    state: State.queued,
    stage: 'respond',
    base: 'c0ffee',
    excluded: 0,
    context_digest: 'd1',
    branch: 'main',
    demo: false,
    agent_names: { respond: 'lead', decide: 'lead' },
    max_reworks: 2,
    reworks: 0,
    retries: 0,
    runs: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
  };
  assert.deepEqual(parseJson(JSON.stringify(task)), task);
});

// The type check rejects these values if a later field becomes required.
test('earlier records and requests need none of the later fields', () => {
  const commit = 'c'.repeat(40);
  const environment: Environment = { image: 'nodejs:24' };
  const version: ContextVersion = { name: 'team', ref: 'refs/heads/main', commit, digest: 'd1' };
  const source: Source = { commit, files: {} };
  const manifest: Manifest = { commit, entries: {} };
  const choice: Choice = { name: 'nodejs', reason: '依存定義と一致' };
  const preparation: Preparation = {
    chosen_by_orchestrator: true,
    name: 'nodejs',
    image: 'nodejs:24',
    reason: choice.reason,
    survey: { commit, files: 0, bytes: 0, tests: 0 },
  };
  const input: NewInput = { project: 'app' };
  const records = { environment, version, source, manifest, choice, preparation, input };
  assert.deepEqual(parseJson(JSON.stringify(records)), records);
});

type Excluded<T> = [NonNullable<T>] extends [never] ? true : false;
type Has<T, Name extends string> = Name extends keyof T ? true : false;

// The type check rejects these values if a private field can be assigned again.
test('stored settings and responses exclude the private fields', () => {
  const excluded: [Excluded<PinnedProject['pages']>, Excluded<PublicLayer['path']>] = [true, true];
  assert.deepEqual(excluded, [true, true]);
});

// The type check rejects these values if a status is renamed or a field becomes required.
test('a task can state what has become of its pull request', () => {
  const statuses: PullRequestStatus[] = ['open', 'closed', 'changed', 'merged'];
  const records: Pick<Task, 'pr_first' | 'pr_head' | 'pr_previous' | 'pr_status' | 'pr_watch_failed'>[] = [
    {},
    { pr_first: true },
    // The status is still the one of the last look that has succeeded.
    { pr_first: true, pr_head: 'c'.repeat(40), pr_status: 'open', pr_watch_failed: true },
    // A revision has a commit to continue, but none of its own yet.
    { pr_first: true, pr_previous: 'b'.repeat(40) },
    ...statuses.map((pr_status) => ({ pr_first: true as const, pr_head: 'c'.repeat(40), pr_status })),
  ];
  assert.deepEqual(parseJson(JSON.stringify(records)), records);
});

// The type check rejects these values if one is renamed or an optional field becomes required.
test('a task can hold what was read on its pull request, also if a part is missing', () => {
  const head = 'c'.repeat(40);
  const post = {
    author: 'reviewer',
    body: '在庫が負の値になります',
    url: 'https://github.com/example/app/pull/7',
    updated_at: '2026-01-02T03:04:05Z',
  };
  const comments: PullComment[] = [
    { ...post, id: 'comment-1', kind: 'comment', trusted: false, truncated: true },
    { ...post, id: 'review-1', kind: 'review', trusted: true, head, request_changes: true },
    { ...post, id: 'line-1', kind: 'line', trusted: true, head, path: 'src/stock.ts', line: 12 },
    // GitHub no longer names a line once the place has changed.
    { ...post, id: 'line-2', kind: 'line', trusted: true, path: 'src/stock.ts', outdated: true },
  ];
  const results: PullFeed['ci'][] = ['none', 'pending', 'success', 'failure', 'unknown'];
  const feed: PullFeed = { head, status: 'open', draft: true, ci: 'none', comments, partial: false };
  const records: Pick<Task, 'pr_feed'>[] = [
    {},
    ...results.map((ci) => ({ pr_feed: { ...feed, ci } })),
    { pr_feed: { ...feed, ci: 'unknown', comments: [], partial: true } },
  ];
  assert.deepEqual(parseJson(JSON.stringify(records)), records);
});

type Same<A, B> = [A, B] extends [B, A] ? true : false;

// The type check rejects these values if one is renamed or an optional field becomes required.
test('a task keeps the review of its pull request apart from the published evidence', () => {
  const phases: PullReview['phase'][] = [
    'observing',
    'deciding',
    'clear',
    'attention',
    'fix',
    'incomplete',
    'applied',
  ];
  const review: PullReview = {
    head: 'c'.repeat(40),
    round: 1,
    phase: 'observing',
    summary: '',
    seen: [],
    comments: [],
    ci: 'pending',
  };
  const opinion = { verdict: 'pass' as const, summary: '確認済み', findings: [] };
  const problem = { basis: 'explicit', source: '条件', example: '問題例', expected: '必要な結果' } as const;
  const repair = { decisions: 1, digest: 'd1', conditions_revision: 0, corrections: [problem] };
  const records: Pick<Task, 'pr_repairs' | 'pr_review'>[] = [
    {},
    { pr_repairs: [repair] },
    ...phases.map((phase) => ({ pr_review: { ...review, phase } })),
    { pr_review: { ...review, opinions: { scope: { lens: 'scope', digest: 'd1', opinion } } } },
    {
      pr_review: {
        ...review,
        phase: 'fix',
        reports: { scope: { lens: 'scope', digest: 'd1', summary: '確認済み', signals: {} } },
        judgment: { verdict: 'change', action: '直します', responses: [] },
        repair: '在庫の下限を直す',
      },
    },
  ];
  assert.deepEqual(parseJson(JSON.stringify(records)), records);
  // The contract of a worker spells out the results of the checks on its own.
  const same: Same<PullReviewInput['ci'], PullFeed['ci']> = true;
  assert.ok(same);
});

// It follows from the registered repository. The type check rejects a field that states it.
test('neither the settings, a project nor a person can state a pull request before an approval', () => {
  const stated: [
    Has<Config, 'pr_first'>,
    Has<Project, 'pr_first'>,
    Has<DefaultsInput, 'pr_first'>,
    Has<ProjectDefinition, 'pr_first'>,
    Has<TargetDefinition, 'pr_first'>,
    Has<NewInput, 'pr_first'>,
    Has<Action, 'pr_first'>,
    Has<Pinned, 'pr_first'>,
  ] = [false, false, false, false, false, false, false, false];
  assert.ok(stated.every((field) => !field));
});

// The origins can name a directory of the host. Only the stored settings have them.
test('nothing that a client receives has a field for the origins of the guidance', () => {
  const shown: [
    Has<Task, 'context_origins'>,
    Has<Task, 'context_anonymous'>,
    Has<ContextMaterial, 'origins'>,
    Has<ContextMaterial, 'anonymous'>,
    Has<ContextVersion, 'path'>,
    Has<ProjectPreview, 'origins'>,
    Has<RegisteredProject, 'path'>,
  ] = [false, false, false, false, false, false, false];
  assert.ok(shown.every((field) => !field));
});
