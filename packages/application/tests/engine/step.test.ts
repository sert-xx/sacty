import assert from 'node:assert/strict';
import test from 'node:test';

import { digest } from '@sacty/contracts/digest';
import type { Result, Spec, Status } from '@sacty/contracts/job';
import { StoreError, type StoreErrorCode } from '@sacty/contracts/store';
import type { Attempt, State, Task } from '@sacty/contracts/task';
import { bindObservation } from '@sacty/domain/policy';
import { actions } from '@sacty/domain/task';

import { createDecisions } from '../../src/decisions.js';
import { work } from '../../src/engine/schedule.js';
import { type Progress, step } from '../../src/engine/step.js';
import type { EngineDependencies } from '../../src/engine/turn.js';
import { evidence } from '../../src/evidence.js';
import type { Change, Tasks } from '../../src/tasks.js';
import { newTask, requester } from '../support.js';
import { candidate, createExecution, pinned as sharing, shared, space } from './execution-support.js';
import { attempt, configured, createWorld, image, pinned, unused } from './step-support.js';

const failed: Result = {
  problem: { code: 'cli', message: '担当の処理が終了しました。' },
  usage: { input_tokens: 3, output_tokens: 2 },
};

function finished({ id }: Spec): Status {
  return { id, phase: 'finished', result: failed };
}

test('a task that waits for a person is left alone', async () => {
  const states: State[] = ['paused', 'blocked', 'proposal', 'ready', 'delivered', 'canceled'];
  for (const state of states) {
    const world = createWorld();
    world.outside.settings = unused;
    await world.keep({ state });
    assert.equal(await step(world.deps, 'task', 1), 'idle', state);
    assert.equal((await world.current()).revision, 1, state);
  }
});

test('without its fixed settings, a task keeps the attempt that has to be removed', async () => {
  const world = createWorld();
  await world.keep({ state: 'running', active: attempt('a') });
  world.memory.contents.delete('task/pin');

  assert.equal(await step(world.deps, 'task', 1), 'stored');
  const { state, after, active, problem } = await world.current();
  assert.deepEqual([state, after, problem?.code], ['blocked', 'blocked', 'snapshot']);
  assert.equal(active?.spec.id, 'a'.repeat(32));
  assert.deepEqual(world.calls, []);
});

test('a failed connection to the store does not count as missing settings', async () => {
  const world = createWorld();
  await world.keep({ state: 'running', active: attempt('a') });
  const cause = new Error('connection lost');
  const tasks = {
    ...world.deps.tasks,
    pinned: async (): Promise<never> => {
      throw cause;
    },
  };
  await assert.rejects(step({ ...world.deps, tasks }, 'task', 1), cause);
  assert.equal((await world.current()).revision, 1);
});

test('a withdrawn permission stops a waiting task and removes a running attempt', async () => {
  const withdrawn = { config: { ...configured(), contexts: {} }, revision: 0 };

  const waiting = createWorld();
  waiting.outside.settings = async () => withdrawn;
  await waiting.keep();
  assert.equal(await step(waiting.deps, 'task', 1), 'stored');
  const stopped = await waiting.current();
  assert.deepEqual([stopped.state, stopped.problem?.code, stopped.runs], ['blocked', 'revoked', 0]);

  const running = createWorld();
  running.outside.settings = async () => withdrawn;
  await running.keep({ state: 'running', active: attempt('a') });
  assert.equal(await step(running.deps, 'task', 1), 'stored');
  const { state, after, problem } = await running.current();
  assert.deepEqual([state, after, problem?.code], ['cleaning', 'blocked', 'revoked']);
  assert.deepEqual(running.calls, []);
});

test('a task of a registered project keeps the reason and its fixed definition', async () => {
  const world = createWorld();
  const definition = { url: 'https://git.example/team/context', commit: 'c0ffee', digest: 'd1' };
  await world.keep({ definition, state: 'running', active: attempt('a') });
  assert.equal(await step(world.deps, 'task', 1), 'stored');
  const stopped = await world.current();
  assert.deepEqual([stopped.state, stopped.problem?.code], ['cleaning', 'unregistered']);
  assert.deepEqual(stopped.definition, definition);
});

test('unreadable settings neither revoke nor advance a task', async () => {
  const world = createWorld();
  await world.keep({ state: 'running', active: attempt('a') });
  world.outside.settings = unused;
  await assert.rejects(step(world.deps, 'task', 1), { code: 'external' });
  assert.equal((await world.current()).revision, 1);
  assert.deepEqual(world.calls, []);
});

test('a removal needs no permission', async () => {
  const world = createWorld();
  await world.keep({ state: 'stopping', after: 'canceled', active: attempt('a') });
  world.outside.settings = unused;
  world.outside.inspect = async ({ id }) => ({ id, phase: 'missing' });

  assert.equal(await step(world.deps, 'task', 0), 'stored');
  const { state, active, after } = await world.current();
  assert.deepEqual([state, active, after], ['canceled', undefined, undefined]);
  assert.deepEqual(world.calls, ['remove a', 'inspect a']);
});

test('a removal that failed waits for its next attempt', async () => {
  const world = createWorld();
  const active = attempt('a', { faults: 1, not_before: 2_001 });
  await world.keep({ state: 'cleaning', after: 'blocked', active });
  assert.equal(await step(world.deps, 'task', 0), 'waiting');
  assert.deepEqual(world.calls, []);
});

test('a refused start is cleaned up, and a person can try it again once it is permitted', async () => {
  const world = createExecution({ ...sharing, roles: pinned.roles });
  world.outside.exists = false;
  const { open, publisher } = world.deps.execution;
  let permitted = false;
  let refusals = 0;
  const deps: EngineDependencies = {
    ...world.deps,
    execution: {
      publisher,
      async open(config) {
        const backend = await open(config);
        return {
          ...backend,
          async ensure(spec, signal) {
            if (permitted) return backend.ensure(spec, signal);
            refusals += 1;
            throw Object.assign(new Error('許可を確認してください'), { code: 'access' });
          },
        };
      },
    },
  };
  const decisions = createDecisions({ ...deps, github: { issue: unused, publish: unused } });
  const retry = async (): Promise<void> => {
    const { revision } = (await deps.tasks.get('task')).task;
    await decisions.act('task', { kind: 'retry', revision }, requester);
  };

  await world.keep({ state: 'queued', base_image: image });
  for (const round of [1, 2]) {
    if (round > 1) await retry();
    // The reservation, the refusal and the removal. Nobody asks again without a person.
    for (const expected of ['stored', 'stored', 'stored', 'idle']) {
      assert.equal(await step(deps, 'task', 1), expected);
    }
    const { task } = await deps.tasks.get('task');
    const message = '許可を確認してください。';
    assert.deepEqual([task.state, task.problem], ['blocked', { code: 'backend', message }]);
    assert.deepEqual([task.active, task.peers, task.workspace], [undefined, undefined, undefined]);
    const offered = actions(task);
    assert.deepEqual(
      ['retry', 'cancel', 'cleanup'].map((kind) => offered.some((other) => other === kind)),
      [true, true, false],
    );
    assert.equal(refusals, round);
  }
  // Nothing was started or loaded.
  const removal = `remove ${image.id}`;
  assert.deepEqual(world.calls, [removal, removal]);

  permitted = true;
  await retry();
  for (let i = 0; i < 5; i++) assert.equal(await step(deps, 'task', 1), 'stored');
  assert.deepEqual(world.calls.slice(2), ['ensure', 'load', 'start']);
});

test('an attempt for another version is neither sent nor collected', async () => {
  const world = createWorld();
  await world.keep({ state: 'running', active: attempt('a', { digest: 'other' }) });
  world.outside.inspect = async (spec) => finished(spec);

  assert.equal(await step(world.deps, 'task', 1), 'stored');
  const { active, problem, usage } = await world.current();
  assert.equal(problem?.code, 'snapshot');
  assert.equal(active?.spec.id, 'a'.repeat(32));
  assert.equal(usage.input_tokens, 0);
  assert.deepEqual(world.calls, []);
});

test('unconfirmed attempts come first, and a slow one does not delay the others', async () => {
  const world = createWorld();
  await world.keep({
    state: 'running',
    active: attempt('a'),
    peers: [attempt('b', { not_before: 2_001 }), attempt('c', { confirmed: false }), attempt('d')],
  });
  assert.equal(await step(world.deps, 'task', 1), 'waiting');
  assert.deepEqual(world.calls, ['inspect c', 'inspect a', 'inspect d']);
  assert.equal((await world.current()).revision, 1);
});

test('an overdue verification ends with every observer beside it, even an unconfirmed one', async () => {
  const world = createExecution({ ...sharing, roles: pinned.roles });
  const { outside } = world;
  outside.inspect = async ({ id }) =>
    outside.exists ? { id, phase: 'running', instance: space.spec.instance } : { id, phase: 'missing' };
  const early: Partial<Attempt> = {
    lens: 'scope',
    verify_id: 'a'.repeat(32),
    confirmed: false,
    deadline: 150_000,
  };
  const observation = { summary: '確認しました', signals: [] };
  await world.keep({
    workspace: space,
    active: shared('a'),
    peers: [shared('b', early, { stage: 'observe' })],
    reports: { acceptance: bindObservation(observation, 'acceptance', candidate.digest) },
  });
  outside.now = 121_000;

  const outcomes: Progress[] = [];
  while (outcomes.at(-1) !== 'idle' && outcomes.length < 10) outcomes.push(await step(world.deps, 'task', 0));
  // The observer is found, the overdue verification is given up, and their environment is removed once.
  assert.deepEqual(outcomes, ['stored', 'stored', 'stored', 'idle']);
  assert.deepEqual(world.calls, ['remove worker']);
  const { task } = await world.deps.tasks.get('task');
  assert.deepEqual([task.state, task.problem?.code, task.reports], ['blocked', 'deadline', undefined]);
  assert.deepEqual([task.active, task.peers, task.workspace], [undefined, undefined, undefined]);
});

test('a step stores one result and leaves the others for the next one', async () => {
  const world = createWorld();
  await world.keep({ state: 'running', active: attempt('a'), peers: [attempt('b')] });
  world.outside.inspect = async (spec) => finished(spec);

  assert.equal(await step(world.deps, 'task', 1), 'stored');
  const { active, peers, revision, usage } = await world.current();
  assert.equal(revision, 2);
  assert.deepEqual(world.calls, ['inspect a']);
  assert.equal(active?.spec.id, 'a'.repeat(32));
  assert.deepEqual(peers, [attempt('b')]);
  assert.deepEqual(usage, failed.usage);
});

test('a result that meets a stop by a person is not adopted', async () => {
  const world = createWorld();
  await world.keep({ state: 'running', active: attempt('a') });
  world.outside.inspect = async (spec) => {
    const stored = await world.deps.tasks.get('task');
    const next = structuredClone(stored.task);
    next.state = 'stopping';
    next.after = 'paused';
    await world.deps.tasks.save(stored, next, { event: { kind: 'pause', detail: '' } });
    return finished(spec);
  };
  await assert.rejects(step(world.deps, 'task', 1), { name: 'StoreError', code: 'conflict' });
  const { state, after, usage } = await world.current();
  assert.deepEqual([state, after, usage.input_tokens], ['stopping', 'paused', 0]);
});

test('an interrupted step stores nothing', async () => {
  const world = createWorld();
  await world.keep({ state: 'running', active: attempt('a') });
  const controller = new AbortController();
  world.outside.inspect = async (spec) => {
    controller.abort();
    return finished(spec);
  };
  await assert.rejects(step(world.deps, 'task', 1, controller.signal), { name: 'AbortError' });
  assert.equal((await world.current()).revision, 1);
});

/** A store that refuses some of the next states before it writes anything. */
function refusing(
  deps: EngineDependencies,
  refused: (next: Task, change: Change) => boolean,
  code: StoreErrorCode = 'too_large',
): EngineDependencies {
  const { tasks } = deps;
  const save: Tasks['save'] = async (stored, next, change) => {
    if (refused(next, change)) throw new StoreError(code);
    return tasks.save(stored, next, change);
  };
  return { ...deps, tasks: { ...tasks, save } };
}

test('a result that is too large is not adopted, and a person can repeat its stage', async () => {
  const world = createExecution({ ...sharing, roles: pinned.roles });
  const { deps, outside } = world;
  const passed: Result = {
    checks: sharing.project.checks.map((command) => ({
      command,
      exit: 0,
      output: '',
      truncated: false,
      duration_ms: 1,
    })),
    usage: { input_tokens: 0, output_tokens: 0 },
  };
  const first = shared('a');
  const { inspect } = outside;
  outside.inspect = async (spec) => {
    const status = await inspect(spec);
    const ended = status.phase === 'running' || (status.phase === 'ready' && spec.id === first.spec.id);
    return ended ? { ...status, phase: 'finished', result: passed } : status;
  };
  await world.keep({ workspace: space, active: first });

  const limited = refusing(deps, (_next, { objects = [] }) => objects.length > 0);
  const outcomes: Progress[] = [];
  while (outcomes.at(-1) !== 'idle' && outcomes.length < 10) outcomes.push(await step(limited, 'task', 1));
  // It stops at once and removes the environment. Nothing is tried again without a person.
  assert.deepEqual(outcomes, ['stored', 'stored', 'idle']);
  const { task: stopped } = await deps.tasks.get('task');
  assert.deepEqual([stopped.state, stopped.stage, stopped.problem?.code], ['blocked', 'verify', 'too_large']);
  assert.match(stopped.problem?.message ?? '', /^保存できる成果のサイズを超えています。この依頼だけ/);
  assert.deepEqual([stopped.active, stopped.workspace], [undefined, undefined]);
  assert.deepEqual(stopped.candidate, candidate);
  assert.deepEqual([stopped.checks, stopped.verifications], [undefined, undefined]);
  assert.ok(stopped.traffic.received_bytes > 0);
  const offered = actions(stopped);
  assert.deepEqual([offered.includes('retry'), offered.includes('accept')], [true, false]);

  // The operator has raised the limit.
  const decisions = createDecisions({ ...deps, github: { issue: unused, publish: unused } });
  await decisions.act('task', { kind: 'retry', revision: stopped.revision }, requester);
  let { task } = await deps.tasks.get('task');
  for (let i = 0; i < 10 && task.checked === undefined; i++) {
    await step(deps, 'task', 1);
    ({ task } = await deps.tasks.get('task'));
  }
  assert.deepEqual([task.checked, task.stage, task.problem], [candidate.digest, 'observe', undefined]);
  assert.deepEqual([task.verifications?.length, task.runs], [1, 1]);
  assert.deepEqual(world.calls, ['remove worker', 'ensure', 'load', 'start']);
});

test('the attempt whose result is too large ends, and its usage is counted once', async () => {
  const world = createWorld();
  await world.keep({ state: 'running', active: attempt('a'), peers: [attempt('b')] });
  world.outside.inspect = async (spec) =>
    spec.id === 'b'.repeat(32) ? finished(spec) : { id: spec.id, phase: 'starting' };

  const deps = refusing(world.deps, (_next, { event }) => event.kind === 'cli');
  assert.equal(await step(deps, 'task', 1), 'stored');
  const { active, after, peers, problem, revision, state, usage } = await world.current();
  assert.deepEqual([state, after, problem?.code, revision], ['cleaning', 'blocked', 'too_large', 2]);
  assert.deepEqual([active, peers], [attempt('b'), [attempt('a')]]);
  assert.deepEqual(usage, failed.usage);
  assert.deepEqual(
    world.memory.events.map(({ kind }) => kind),
    ['created', 'too_large'],
  );
});

test('a stop by a person wins over a result that is too large', async () => {
  const world = createWorld();
  await world.keep({ state: 'running', active: attempt('a') });
  world.outside.inspect = async (spec) => {
    const stored = await world.deps.tasks.get('task');
    const next = structuredClone(stored.task);
    next.state = 'stopping';
    next.after = 'canceled';
    await world.deps.tasks.save(stored, next, { event: { kind: 'cancel', detail: '' } });
    return finished(spec);
  };
  const deps = refusing(world.deps, (_next, { event }) => event.kind === 'cli');
  await assert.rejects(step(deps, 'task', 1), { code: 'conflict' });
  const { after, problem, state } = await world.current();
  assert.deepEqual([state, after, problem], ['stopping', 'canceled', undefined]);
});

test('no other failed save is taken for a result that is too large', async () => {
  const codes: StoreErrorCode[] = ['database', 'lease', 'conflict', 'object_exists'];
  for (const code of codes) {
    const world = createWorld();
    await world.keep({ state: 'running', active: attempt('a') });
    world.outside.inspect = async (spec) => finished(spec);
    const deps = refusing(world.deps, (_next, { event }) => event.kind === 'cli', code);
    await assert.rejects(step(deps, 'task', 1), { code });
    assert.equal((await world.current()).revision, 1, code);
  }

  // Not even the short record of the stop fits, so this cannot be solved within the task.
  const full = createWorld();
  await full.keep({ state: 'running', active: attempt('a') });
  full.outside.inspect = async (spec) => finished(spec);
  await assert.rejects(
    step(
      refusing(full.deps, () => true),
      'task',
      1,
    ),
    { code: 'too_large' },
  );
  assert.equal((await full.current()).revision, 1);

  // The outcome that a person has chosen stays.
  const removed = createWorld();
  await removed.keep({ state: 'stopping', after: 'canceled', active: attempt('a') });
  removed.outside.inspect = async ({ id }) => ({ id, phase: 'missing' });
  const cleaning = refusing(removed.deps, (_next, { event }) => event.kind === 'cleaned');
  await assert.rejects(step(cleaning, 'task', 1), { code: 'too_large' });
  assert.equal((await removed.current()).after, 'canceled');
});

test('the other tasks go on beside one whose result is too large', async () => {
  const world = createWorld();
  await world.keep({ state: 'running', active: attempt('a') });
  await world.deps.tasks.create(
    { key: 'other', input_hash: 'other' },
    newTask({ id: 'other', pin_digest: digest(pinned), state: 'running', active: attempt('b') }),
    { event: { kind: 'created', detail: '' }, objects: [evidence('pin', pinned)] },
  );
  world.outside.inspect = async (spec) =>
    world.calls.includes(`remove ${spec.id[0]}`) ? { id: spec.id, phase: 'missing' } : finished(spec);

  const deps = refusing(world.deps, ({ id }, { event }) => id === 'task' && event.kind === 'cli');
  let leases = 0;
  const store: EngineDependencies['store'] = {
    ...deps.store,
    shared: true,
    async workset() {
      const active = [...world.memory.records.values()]
        .filter(({ state }) => state === 'running' || state === 'cleaning')
        .map(({ id }) => id);
      return { active, queued: [], used: active.length };
    },
    withLease(signal, run) {
      leases += 1;
      return run(signal);
    },
  };
  const { signal } = new AbortController();
  await work({ ...deps, store }, (id, slots, active) => step(deps, id, slots, active), true, signal);

  const { task: other } = await deps.tasks.get('other');
  const { problem, state } = await world.current();
  assert.deepEqual([state, problem?.code], ['blocked', 'too_large']);
  // It ends with its own result.
  assert.deepEqual([other.state, other.problem?.code, other.usage], ['blocked', 'cli', failed.usage]);
  assert.equal(leases, 1);
});

test('a task without an environment keeps its image after the tag has moved', async () => {
  const world = createExecution({ ...sharing, roles: pinned.roles });
  await world.keep({ state: 'queued' });
  assert.equal(await step(world.deps, 'task', 1), 'stored');

  const opened = new Set<string>();
  const moved: EngineDependencies = {
    ...world.deps,
    images: { resolve: async () => ({ reference: image.reference, id: `sha256:${'b'.repeat(64)}` }) },
    execution: {
      ...world.deps.execution,
      open(backend) {
        opened.add(backend.image);
        return world.deps.execution.open(backend);
      },
    },
  };
  for (let i = 0; i < 5; i++) assert.equal(await step(moved, 'task', 1), 'stored');
  assert.deepEqual(world.calls, ['ensure', 'load', 'start']);
  assert.deepEqual([...opened], [image.id]);
  const { task } = await moved.tasks.get('task');
  assert.deepEqual([task.base_image, task.active?.spec.image], [image, image.id]);
  assert.equal((await moved.tasks.pinned(task)).backend.image, image.reference);
});

test('without a grant, a task may use the whole limit', async () => {
  const granted = createWorld();
  await granted.keep({ base_image: image });
  assert.equal(await step(granted.deps, 'task', 0), 'waiting');
  assert.equal(await step(granted.deps, 'task', undefined), 'stored');
  const { state, runs } = await granted.current();
  assert.deepEqual([state, runs], ['running', 1]);
});
