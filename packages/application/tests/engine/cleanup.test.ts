import assert from 'node:assert/strict';
import test from 'node:test';

import type { Problem } from '@sacty/contracts/job';
import type { Pinned, Task, UnmetRecord } from '@sacty/contracts/task';
import { actions, unmetProblem } from '@sacty/domain/task';

import { clean } from '../../src/engine/cleanup.js';
import type { NewTask } from '../../src/tasks.js';
import { createExecution, pinned, shared, space } from './execution-support.js';
import { attempt } from './step-support.js';

const deferred: Problem = { code: 'limit', message: '利用上限に達しました。' };
const unmet: UnmetRecord = {
  id: 'a'.repeat(32),
  stage: 'observe',
  items: [{ feature: '在庫API', reason: '最新の値が必要', done: '', remaining: '現在の在庫数を照会する' }],
};

test('a removal is requested once and awaited until the environment is gone', async () => {
  const world = createExecution();
  let polls = 0;
  world.outside.inspect = async ({ id }) => ({ id, phase: ++polls < 3 ? 'lost' : 'missing' });
  const running = { workspace: space, active: shared('a') };
  const { task } = await world.keep({ state: 'stopping', after: 'paused', ...running });
  const { next, change } = await clean(world.deps, task, pinned);
  assert.equal(polls, 3);
  assert.deepEqual(world.calls, ['remove worker']);
  assert.equal(change.event.kind, 'cleaned');
  assert.equal(next.state, 'paused');
  assert.deepEqual([next.after, next.active, next.workspace], [undefined, undefined, undefined]);
});

test('an interrupted removal is repeated by the next step', async () => {
  const world = createExecution();
  const { inspect } = world.outside;
  const { task } = await world.keep({ state: 'stopping', after: 'canceled', active: shared('a') });
  const controller = new AbortController();
  world.outside.inspect = async ({ id }) => {
    controller.abort();
    return { id, phase: 'lost' };
  };
  await assert.rejects(clean(world.deps, task, pinned, controller.signal), { name: 'AbortError' });
  assert.deepEqual([task.state, task.after], ['stopping', 'canceled']);

  world.outside.inspect = inspect;
  assert.equal((await clean(world.deps, task, pinned)).next.state, 'canceled');
});

test('a removal that keeps failing waits for a person without losing the resource or the outcome', async () => {
  const world = createExecution();
  world.outside.remove = async () => {
    throw new Error('connection refused');
  };
  let { task }: { task: Task } = await world.keep({ state: 'cleaning', after: 'ready', active: shared('a') });
  for (let contact = 1; contact <= 3; contact++) {
    const { next, change } = await clean(world.deps, task, pinned);
    assert.deepEqual([change.event.kind, next.state], ['reconnecting', 'cleaning']);
    task = next;
  }
  const { next, change } = await clean(world.deps, task, pinned);
  assert.equal(change.event.kind, 'cleanup_blocked');
  assert.deepEqual([next.state, next.after, next.active], ['blocked', 'ready', shared('a')]);
  assert.deepEqual(actions(next), ['cleanup']);

  world.outside.remove = async () => {};
  const resumed = await clean(world.deps, { ...next, state: 'cleaning' }, pinned);
  assert.deepEqual([resumed.next.state, resumed.next.active], ['ready', undefined]);
});

test('separate environments are removed one after the other', async () => {
  const separate: Pinned = { ...pinned, backend: { kind: 'docker', image: 'worker' } };
  const world = createExecution(separate);
  world.outside.inspect = async ({ id }) => ({ id, phase: 'missing' });
  const group = { active: attempt('a'), peers: [attempt('b', { faults: 2, not_before: 9_000 })] };

  const { task } = await world.keep({ state: 'cleaning', after: 'blocked', ...group });
  const first = (await clean(world.deps, task, separate)).next;
  assert.deepEqual([first.state, first.after], ['cleaning', 'blocked']);
  assert.deepEqual([first.active, first.peers], [attempt('b'), undefined]);
  const second = (await clean(world.deps, first, separate)).next;
  assert.deepEqual([second.state, second.after, second.active], ['blocked', undefined, undefined]);

  // A finished observer does not stop the others.
  const { next } = await clean(world.deps, { ...task, after: 'queued' }, separate);
  assert.deepEqual([next.state, next.after, next.active], ['running', undefined, group.peers[0]]);
});

test('the next attempt takes over the shared environment', async () => {
  const world = createExecution();
  const { task } = await world.keep({
    state: 'cleaning',
    after: 'queued',
    workspace: space,
    active: shared('a'),
    peers: [shared('b')],
    deferred_problem: deferred,
  });
  const { next, change } = await clean(world.deps, task, pinned);
  assert.equal(change.event.kind, 'retained');
  assert.deepEqual([next.state, next.after], ['running', undefined]);
  assert.deepEqual([next.active, next.peers], [shared('b'), undefined]);
  assert.deepEqual([next.workspace, next.deferred_problem], [space, deferred]);
  assert.deepEqual(world.calls, []);
});

test('without another attempt, the shared environment waits for the next stage', async () => {
  const world = createExecution();
  const running = { workspace: space, active: shared('a') };
  const { task } = await world.keep({ state: 'cleaning', after: 'queued', ...running });
  const { next } = await clean(world.deps, task, pinned);
  assert.deepEqual([next.state, next.after, next.active], ['queued', undefined, undefined]);
  assert.deepEqual(next.workspace, space);
  assert.deepEqual(world.calls, []);
});

test('a retired environment ends all of its attempts, and a postponed problem stops the task', async () => {
  const world = createExecution();
  const { task } = await world.keep({
    state: 'cleaning',
    after: 'queued',
    workspace: { ...space, retire: true },
    active: shared('a'),
    peers: [shared('b')],
    deferred_problem: deferred,
  });
  const { next } = await clean(world.deps, task, pinned);
  assert.deepEqual(world.calls, ['remove worker']);
  assert.deepEqual([next.state, next.problem, next.deferred_problem], ['blocked', deferred, undefined]);
  assert.deepEqual([next.active, next.peers, next.workspace], [undefined, undefined, undefined]);
});

test('unmet work outlives its environment and stops the task, except for a cancellation', async () => {
  const shapes: Partial<NewTask>[] = [
    // A retired environment also ends the attempts that would have gone on.
    { state: 'cleaning', after: 'queued', workspace: { ...space, retire: true }, peers: [shared('b')] },
    { state: 'cleaning', after: 'queued', workspace: space, deferred_problem: deferred },
    { state: 'stopping', after: 'paused', workspace: space },
  ];
  for (const shape of shapes) {
    const world = createExecution();
    const { task } = await world.keep({ ...shape, active: shared('a'), unmet });
    const { next } = await clean(world.deps, task, pinned);
    assert.deepEqual(world.calls, ['remove worker']);
    assert.deepEqual([next.state, next.problem, next.unmet], ['blocked', unmetProblem(unmet), unmet]);
    assert.deepEqual([next.deferred_problem, next.workspace], [undefined, undefined]);
    assert.deepEqual(actions(next), ['answer', 'cancel', 'amend']);
  }

  const world = createExecution();
  const running = { workspace: space, active: shared('a'), unmet };
  const { task } = await world.keep({ state: 'stopping', after: 'canceled', ...running });
  assert.equal((await clean(world.deps, task, pinned)).next.state, 'canceled');
});

test('attempts beside a report of unmet work go on in the shared environment', async () => {
  const world = createExecution();
  const { task } = await world.keep({
    state: 'cleaning',
    after: 'queued',
    workspace: space,
    active: shared('a'),
    peers: [shared('b')],
    unmet,
  });
  const { next } = await clean(world.deps, task, pinned);
  assert.deepEqual([next.state, next.active, next.unmet], ['running', shared('b'), unmet]);
  assert.deepEqual(world.calls, []);
});

test('an environment is removed with the image that it was created from', async () => {
  const world = createExecution();
  const { task } = await world.keep({ state: 'cleaning', after: 'queued', active: shared('a') });
  const chosen: Pinned = { ...pinned, backend: { ...pinned.backend, image: 'chosen' } };
  assert.equal((await clean(world.deps, task, chosen)).next.state, 'queued');
  assert.deepEqual(world.calls, ['remove worker']);
});

test('a removal without a recorded outcome only stops this task', async () => {
  const world = createExecution();
  const { task } = await world.keep({ state: 'cleaning', workspace: space, active: shared('a') });
  const { next } = await clean(world.deps, task, pinned);
  assert.deepEqual([next.after, next.problem?.code], ['blocked', 'snapshot']);
  assert.deepEqual(next.active, shared('a'));
});
