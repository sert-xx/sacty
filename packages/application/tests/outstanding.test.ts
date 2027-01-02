import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DamagedTaskError, StoreError, type OpenedStore, type TaskRecord } from '@sacty/contracts/store';
import type { DamagedTask, PendingPage, State, Task } from '@sacty/contracts/task';

import { findOutstanding, type Concern } from '../src/outstanding.js';
import { attempt } from './engine/step-support.js';
import { newTask } from './support.js';

type Journal = Pick<OpenedStore, 'shared' | 'withLease' | 'scan' | 'saves' | 'registers'>;
type Entry = TaskRecord | DamagedTask;

const { signal } = new AbortController();
const page: PendingPage = { target: 'guide', ref: 'r@1', revision: 3, preview: 'p', edition: 'e1' };

const idOf = (number: number): string => number.toString(16).padStart(32, '0');

function record(number: number, changes: Partial<Task> = {}): TaskRecord {
  const id = idOf(number);
  const task = newTask({ id, state: 'delivered' });
  const body: Task = { ...task, revision: 1, created: 1, updated: 1, ...changes };
  return { id, key: id, input_hash: id, state: body.state, revision: 1, created: 1, updated: number, body };
}

/** Holds the entries in the order of their IDs and notes the size of every part. */
function journal(entries: readonly Entry[], changes: Partial<Journal> = {}): Journal & { parts: number[] } {
  const parts: number[] = [];
  return {
    parts,
    shared: false,
    registers: { read: async () => undefined, commit: async () => assert.fail('read only') },
    withLease: (signal, work) => work(signal),
    saves: async () => entries.length,
    scan: async (after, limit) => {
      const part = entries.filter(({ id }) => id > after).slice(0, limit);
      parts.push(part.length);
      return part;
    },
    ...changes,
  };
}

test('open tasks are found among hundreds of finished ones, a few bodies at a time', async () => {
  const open = new Map<number, Partial<Task>>([
    [0, { state: 'publishing', action_at: 1 }],
    [201, { page_pending: page }],
    [449, { state: 'queued' }],
  ]);
  const store = journal(Array.from({ length: 450 }, (_, number) => record(number, open.get(number))));
  const { tasks, ...rest } = await findOutstanding(store, signal);
  assert.deepEqual(rest, {
    shared: false,
    total: 450,
    updated: 449,
    states: { publishing: 1, delivered: 448, queued: 1 },
    unsettled: 3,
    unverified: 0,
  });
  assert.deepEqual(
    tasks.map(({ id, concerns }) => [id, concerns]),
    [
      [idOf(0), ['pull']],
      [idOf(201), ['page']],
      [idOf(449), ['queued']],
    ],
  );
  assert.ok(Math.max(...store.parts) <= 50);
});

test('what may exist elsewhere is told apart from what only waits', async () => {
  const active = attempt('a');
  const workspace = { spec: { ...active.spec, runtime: 'b'.repeat(32) }, loaded: true, expires: 9 };
  const cases: [Partial<Task>, Concern[]][] = [
    [{ state: 'publishing', action_at: 1 }, ['pull']],
    [{ state: 'delivered', page_pending: page }, ['page']],
    [{ state: 'running', active }, ['environment']],
    [{ state: 'stopping', after: 'paused', active }, ['environment']],
    [{ state: 'cleaning' }, ['environment']],
    [{ state: 'blocked', active }, ['environment']],
    [{ state: 'queued' }, ['queued']],
    // Between two stages, the environment goes on without an attempt.
    [{ state: 'queued', workspace }, ['environment', 'queued']],
    // A refused publication can leave a branch, and a changed pull request stays where it is.
    [{ state: 'approved', action_at: 1 }, ['earlier']],
    [{ state: 'canceled', action_at: 1 }, ['earlier']],
    [{ state: 'queued', action_at: 1 }, ['queued', 'earlier']],
    [{ state: 'paused' }, ['waiting']],
    [{ state: 'blocked' }, ['waiting']],
    [{ state: 'proposal' }, ['waiting']],
    [{ state: 'ready' }, ['waiting']],
    // The next start publishes it, unless that has failed before.
    [{ state: 'ready', pr_first: true }, ['queued']],
    [{ state: 'ready', pr_first: true, problem: { code: 'publish', message: '' } }, ['waiting']],
    [{ state: 'approved' }, ['waiting']],
    [{ state: 'published', action_at: 1, published_url: 'https://github.com/example/app/pull/1' }, []],
    [{ state: 'delivered' }, []],
    [{ state: 'canceled' }, []],
  ];
  for (const [changes, expected] of cases) {
    const found = await findOutstanding(journal([record(1, changes)]), signal);
    const label = JSON.stringify(changes);
    assert.deepEqual(found.tasks[0]?.concerns ?? [], expected, label);
    const settled = expected.every((concern) => concern === 'earlier' || concern === 'waiting');
    // Also without anything to settle first, a pull request may be left on GitHub.
    const unverified = expected.includes('earlier') ? 1 : 0;
    assert.deepEqual([found.total, found.unsettled, found.unverified], [1, settled ? 0 : 1, unverified], label);
  }
});

test('a removal tells whether the work goes on after it', async () => {
  const cases: [Partial<Task>, State | undefined][] = [
    [{ state: 'cleaning', after: 'queued', active: attempt('a') }, 'queued'],
    [{ state: 'stopping', after: 'paused', active: attempt('a') }, 'paused'],
    // A failed removal keeps what follows it, and `cleanup` does not change that.
    [{ state: 'blocked', after: 'queued', active: attempt('a') }, 'queued'],
    [{ state: 'running', active: attempt('a') }, undefined],
  ];
  for (const [changes, expected] of cases) {
    const { tasks } = await findOutstanding(journal([record(1, changes)]), signal);
    assert.deepEqual([tasks[0]?.concerns, tasks[0]?.after], [['environment'], expected], changes.state);
  }
});

test('an open task names its traces but not its content', async () => {
  const spec = attempt('a').spec;
  const changes: Partial<Task> = {
    state: 'running',
    active: attempt('a', { spec: { ...spec, runtime: 'b'.repeat(32) } }),
    peers: [attempt('c', { spec: { ...spec, id: 'c'.repeat(32), runtime: 'b'.repeat(32) } }), attempt('d')],
    page_pending: { ...page, id: '42' },
    github: 'example/app',
    input: { ...newTask().input, issue: 7, request: '本文' },
  };
  const { tasks } = await findOutstanding(journal([record(1, changes)]), signal);
  assert.deepEqual(tasks, [
    {
      id: idOf(1),
      revision: 1,
      state: 'running',
      concerns: ['page', 'environment'],
      project: 'stock',
      title: '在庫を表示する',
      backend: 'local',
      issue: 7,
      github: 'example/app',
      page: { target: 'guide', edition: 'e1', id: '42' },
      containers: [`sacty-v2-${'b'.repeat(32)}`, `sacty-v2-${'d'.repeat(32)}`],
    },
  ]);
});

test('a task that cannot be read never passes for a finished one', async () => {
  const times = { revision: 2, created: 1, updated: 1 };
  const broken = new DamagedTaskError({ id: idOf(1), state: 'delivered', ...times }).task;
  // Valid JSON of another task, and a state that only another version knows.
  const replaced = { ...record(2), body: record(9).body };
  const unknown = record(3, { state: 'archived' as string as State });
  const found = await findOutstanding(journal([broken, replaced, unknown, record(4)]), signal);
  assert.deepEqual([found.total, found.unsettled, found.states], [4, 3, { delivered: 1 }]);
  assert.deepEqual(
    found.tasks.map(({ id, concerns }) => [id, concerns]),
    [1, 2, 3].map((number) => [idOf(number), ['damaged']]),
  );
});

test('whatever hides a part of the journal is an error and never a result', async () => {
  const entries = [record(1)];
  let saves = 0;
  const cases: [Partial<Journal>, object][] = [
    [
      { withLease: () => Promise.reject(new StoreError('lease')) },
      { code: 'action', message: /up、serve、work のいずれかがまだ動いています/ },
    ],
    [{ saves: async () => saves++ }, { code: 'conflict', message: /更新された/ }],
    [{ scan: () => Promise.reject(new StoreError('database')) }, { code: 'database' }],
  ];
  for (const [changes, expected] of cases) {
    await assert.rejects(findOutstanding(journal(entries, changes), signal), expected);
  }
  await assert.rejects(findOutstanding(journal(entries), AbortSignal.abort()), { name: 'AbortError' });
});

test('a remote write can still be pending after delivery, or need checking after a manual stop', async () => {
  const ticket = { ticket: { report: true } };
  const rounds = (...states: string[]) => ({ rounds: states.map((status) => ({ publication: { status } })) });
  const cases: [object, Concern[]][] = [
    [{ external_review: rounds('posted', 'pending') }, ['review']],
    [{ external_review: rounds('unresolved', 'posted') }, ['unchecked']],
    [{ external_review: rounds('posted', 'refused') }, []],
    [{ repair_pull: { confirmed: {} } }, ['append']],
    [{ repair_pull: { confirmed: {}, applied: 'abc' } }, []],
    [{ repair_pull: { confirmed: {}, rejected: {} } }, ['unchecked']],
    [{ repair_pull: { rejected: {} } }, []],
    [{ operation: { step: 'pending' } }, ['operation']],
    [{ service_work: { attempt: 'x', calls: [{ method: 'PUT', status: 0 }] } }, ['service']],
    [{ state: 'canceled', service_work: { attempt: 'x', calls: [{ method: 'PUT', status: 0 }] } }, ['service']],
    [{ service_work: { attempt: 'x' } }, ['service']],
    [{ service_work: { attempt: 'x', calls: [{ method: 'PUT', status: 200 }] } }, []],
    [{ operation: { step: 'done', unresolved: true } }, ['unchecked']],
    [{ operation: { step: 'done' } }, []],
    [{ origin: ticket }, ['notify']],
    [{ origin: ticket, jira_report: { status: 'sending' } }, ['notification']],
    [{ origin: ticket, jira_report: { status: 'unknown' } }, ['notification']],
    [{ origin: ticket, jira_report: { status: 'deferred' } }, ['notify']],
    [{ origin: ticket, jira_report: { status: 'sent' } }, []],
    [{ origin: ticket, jira_report: { status: 'refused' } }, []],
    [{ origin: ticket, state: 'proposal' }, ['waiting']],
    [{ state: 'coordinating', bundle: { pending: { spec: attempt('b').spec } } }, ['environment', 'queued']],
  ];
  for (const [parts, expected] of cases) {
    const found = await findOutstanding(journal([record(1, parts)]), signal);
    assert.deepEqual(found.tasks[0]?.concerns ?? [], expected, JSON.stringify(parts));
    assert.equal(found.unverified, expected.includes('unchecked') ? 1 : 0);
    assert.equal(found.unsettled, expected.some((x) => x !== 'unchecked' && x !== 'waiting') ? 1 : 0);
    if (expected.includes('environment'))
      assert.deepEqual(found.tasks[0].containers, ['sacty-v2-' + 'b'.repeat(32)]);
  }
});

test('automation has its own revisions outside the task journal', async () => {
  const rule = { id: 'r1', subscription: { kind: 'github', match: 'not shown' } };
  const store = (rows: unknown[]) =>
    journal([record(1)], {
      registers: {
        read: async (kind: string) =>
          kind === 'index' ? { revision: 1, body: { ids: ['r1'] } } : rows.shift(),
        commit: async () => assert.fail('read only'),
      } as Journal['registers'],
    });
  const on = { revision: 1, body: rule },
    off = { revision: 2, body: { ...rule, paused: 10 } };
  const found = await findOutstanding(store([on, on]), signal);
  assert.deepEqual(found.activeRules, [{ id: 'r1', revision: 1, kind: 'github' }]);
  assert.equal((await findOutstanding(store([off, off]), signal)).activeRules, undefined);
  await assert.rejects(findOutstanding(store([on, off]), signal), { code: 'conflict' });
  await assert.rejects(findOutstanding(store([off, { ...on, revision: 3 }]), signal), { code: 'conflict' });
  for (const bad of [
    undefined,
    { revision: 1, body: { ...rule, id: 'r2' } },
    { revision: 1, body: { ...rule, paused: null } },
  ])
    await assert.rejects(findOutstanding(store([bad]), signal), { code: 'action' });
});
