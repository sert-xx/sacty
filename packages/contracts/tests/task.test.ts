import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseJson } from '../src/json.js';
import {
  ActionKind,
  BehaviorStatus,
  BehaviorTrend,
  FeedbackMode,
  OutputKind,
  State,
  TaskMode,
  TrialStatus,
  type PinnedProject,
  type PublicLayer,
  type Task,
} from '../src/task.js';

// Clients and stored records use these values. The lists are spelled out so
// that a renamed value fails here instead of in a running task.
test('task enumerations keep their wire values', () => {
  const cases: [Record<string, string>, string[]][] = [
    [
      State,
      [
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

type Excluded<T> = [NonNullable<T>] extends [never] ? true : false;

// The type check rejects these values if a private field can be assigned again.
test('stored settings and responses exclude the private fields', () => {
  const excluded: [Excluded<PinnedProject['pages']>, Excluded<PublicLayer['path']>] = [true, true];
  assert.deepEqual(excluded, [true, true]);
});
