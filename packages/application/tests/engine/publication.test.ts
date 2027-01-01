import assert from 'node:assert/strict';
import test from 'node:test';

import type { PullFeed, Task } from '@sacty/contracts/task';
import { actions } from '@sacty/domain/task';

import { createEngine } from '../../src/engine.js';
import type { GitHub } from '../../src/ports.js';
import type { Engine } from '../../src/service.js';
import { createWorld, draftHead, draftUrl } from '../decisions/support.js';
import { attempt, createWorld as createEngineWorld } from './step-support.js';

/** The last step of a verified change, which removes its environment. */
const ending: Partial<Task> = { pr_first: true, state: 'cleaning', after: 'ready', active: attempt('a') };

/** The real scheduler and the real publication, on a journal with one task. */
function createScheduler(readPullFeed?: GitHub['readPullFeed']) {
  const world = createWorld();
  const { deps, outside } = createEngineWorld();
  outside.inspect = async ({ id }) => ({ id, phase: 'missing' });
  const engine: Engine = createEngine({
    ...deps,
    ...world.deps,
    execution: deps.execution,
    github: { ...world.deps.github, readPullFeed },
    store: {
      ...deps.store,
      revisions: async () => [...world.memory.records.values()].map(({ id, revision }) => ({ id, revision })),
      async workset() {
        const records = [...world.memory.records.values()];
        const active = records.filter(({ state }) => state === 'cleaning').map(({ id }) => id);
        return { active, queued: [], used: active.length };
      },
      async scan(after, limit, state) {
        const found = [...world.memory.records.values()]
          .filter((record) => record.id > after && (state === undefined || record.state === state))
          .sort((a, b) => (a.id < b.id ? -1 : 1));
        return structuredClone(found.slice(0, limit));
      },
    },
  });
  const current = async (): Promise<Task> => (await world.tasks.get('task')).task;
  return { ...world, current, engine };
}

test('a verified change is published once, right after its last step or by a later start', async () => {
  for (const interrupted of [false, true]) {
    const { current, engine, judged, releases } = createScheduler();
    await judged(ending);
    if (interrupted) {
      // A single step never publishes, so this is how a stop in between leaves the task.
      await engine.step('task');
      assert.deepEqual([(await current()).state, releases.length], ['ready', 0]);
      await engine.step('task');
      assert.equal(releases.length, 0);
    }
    await engine.work(true);
    const task = await current();
    assert.deepEqual([task.state, task.published_url], ['published', draftUrl], task.problem?.message);
    assert.deepEqual([task.pr_head, task.pr_status], [draftHead, 'open']);
    // Nobody has asked for it.
    assert.equal(task.acts, undefined);

    await engine.work(true);
    assert.deepEqual([await current(), releases.length], [task, 1]);
  }
});

/** A drain that never becomes idle has to fail instead of keeping the test run open. */
test('a new draft is looked at before the work is idle', { timeout: 30_000 }, async () => {
  const feed: PullFeed = {
    head: draftHead,
    status: 'open',
    draft: true,
    ci: 'pending',
    comments: [],
    partial: false,
  };
  const reads: Task[] = [];
  const { current, engine, judged, releases } = createScheduler(async (task) => {
    reads.push(task);
    return feed;
  });
  await judged(ending);
  await engine.work(true);
  // The checks are still running, but nothing waits for them.
  assert.deepEqual([reads.length, reads[0].state, reads[0].pr_head], [1, 'published', draftHead]);
  assert.deepEqual([(await current()).pr_feed, releases.length], [feed, 1]);
  assert.equal((await current()).acts, undefined);
});

test('a look that fails is noted once and does not keep the work going', { timeout: 30_000 }, async () => {
  let reads = 0;
  const { current, engine, judged } = createScheduler(async () => {
    reads += 1;
    throw new Error('接続が切れました');
  });
  await judged(ending);
  await engine.work(true);
  const task = await current();
  assert.deepEqual([task.state, task.pr_status, task.pr_watch_failed], ['published', 'open', true]);
  assert.equal(reads, 1);

  // Another start looks again and has nothing to add.
  await engine.work(true);
  assert.deepEqual([await current(), reads], [task, 2]);
});

test('a merge is noticed while the revision after it has stopped', { timeout: 30_000 }, async () => {
  const { current, engine, judged, releases } = createScheduler(async ({ pr_head: head = '' }) => ({
    head,
    status: 'merged',
    draft: false,
    ci: 'success',
    comments: [],
    partial: false,
  }));
  const problem = { code: 'rework_limit', message: '自動修正の上限に達しました' };
  const revising: Partial<Task> = { pr_first: true, published_url: draftUrl, pr_previous: draftHead };
  await judged({ ...revising, state: 'blocked', problem });
  await engine.work(true);
  const task = await current();
  assert.deepEqual([task.state, task.problem, releases.length], ['blocked', problem, 0]);
  assert.deepEqual([task.pr_feed?.status, task.pr_feed?.head], ['merged', draftHead]);
  assert.deepEqual([task.pr_status, task.pr_head], [undefined, undefined]);

  await engine.work(true);
  assert.deepEqual(await current(), task);
});

test('a change that needs an approval here is left to a person', async () => {
  const { current, engine, judged, releases } = createScheduler();
  await judged({ ...ending, pr_first: undefined });
  await engine.work(true);
  const task = await current();
  assert.deepEqual([task.state, task.problem, releases.length], ['ready', undefined, 0]);
  assert.ok(actions(task).includes('accept'));
});

test('a failure leaves its reason and is not repeated without a person', async () => {
  type Scheduler = ReturnType<typeof createScheduler>;
  const cases: [name: string, calls: number, reason: RegExp, fail: (scheduler: Scheduler) => void][] = [
    ['withdrawn', 0, /現在の運用設定では許可されていません/, ({ config }) => (config.projects = {})],
    ['lost', 0, /復元できません/, ({ memory }) => memory.contents.delete('task/version/edit')],
    [
      'refused',
      1,
      /拒否/,
      ({ outside }) => {
        outside.publish = async () => {
          throw Object.assign(new Error('GitHub が拒否しました'), { code: 'refused' });
        };
      },
    ],
  ];
  for (const [name, calls, reason, fail] of cases) {
    const scheduler = createScheduler();
    const { current, engine, judged, releases } = scheduler;
    await judged(ending);
    fail(scheduler);
    // It must not stop the scheduler either.
    await engine.work(true);
    const task = await current();
    assert.deepEqual([task.state, task.problem?.code], ['ready', 'publish'], name);
    assert.match(task.problem?.message ?? '', reason, name);
    const offered = actions(task);
    assert.deepEqual([offered.includes('publish'), offered.includes('accept')], [true, false], name);

    await engine.work(true);
    assert.deepEqual([await current(), releases.length], [task, calls], name);
  }
});

test('an unknown outcome waits for a reconciliation instead of another attempt', async () => {
  const { act, current, engine, judged, outside, releases } = createScheduler();
  await judged(ending);
  outside.publish = async () => {
    throw new Error('connection lost');
  };
  await engine.work(true);
  await engine.work(true);
  const task = await current();
  assert.deepEqual([task.state, task.problem?.code], ['publishing', 'publish_unconfirmed']);
  assert.deepEqual([actions(task), releases.length], [['reconcile'], 1]);

  outside.publish = async () => draftUrl;
  const found = await act(task, { kind: 'reconcile' });
  assert.deepEqual([found.state, found.pr_head], ['published', draftHead]);
});
