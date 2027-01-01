import assert from 'node:assert/strict';
import test from 'node:test';

import type { Problem, Usage } from '@sacty/contracts/job';
import type { Pricing } from '@sacty/contracts/pricing';
import { StoreError } from '@sacty/contracts/store';
import type { Assignment, Attempt, AttemptRecord, Pinned, Task, UsedAgent } from '@sacty/contracts/task';

import { clean } from '../../src/engine/cleanup.js';
import { closeAttempts, fixAgent, keepRecord, record, unstarted, usageOf } from '../../src/engine/ledger.js';
import { step } from '../../src/engine/step.js';
import { openTasks, type NewTask } from '../../src/tasks.js';
import { finish, postpone, problem, type Transition } from '../../src/transitions.js';
import { createExecution, pinned, shared, space } from './execution-support.js';
import { attempt, createWorld } from './step-support.js';

const model = 'gpt-6.1-terra';
const agent: UsedAgent = { provider: 'codex', model, auth: 'api-key' };
const assignment: Assignment = {
  agent: { provider: 'codex', model },
  auth: { mode: 'api-key', secret: 'env:SYNTHETIC_KEY' },
};
const event = { kind: 'changed', detail: '' };
const deadline: Problem = { code: 'deadline', message: '制限時間を超えました。' };
const refusal: Problem = { code: 'provider_auth', message: '認証情報を取得できません。' };
const id = 'a'.repeat(32);

/** One million uncached tokens, which cost exactly the rate below. */
const usage: Usage = {
  input_tokens: 1_000_000,
  output_tokens: 0,
  details: {
    status: 'reported',
    models: [
      { tokens: { input: 1_000_000, cache_read: 0, cache_write_short: 0, cache_write_long: 0, output: 0 } },
    ],
  },
};

function pricingAt(input: number): Pricing {
  const rates = { input, cache_read: 0, cache_write_short: 0, cache_write_long: 0, output: 0 };
  return { edition: 'e1', sources: {}, common: { codex: { [model]: { rates } }, claude: {} } };
}

/** A stored task whose running attempt was reserved at the given rate. */
async function reserved(rate: number): Promise<{
  world: ReturnType<typeof createWorld>;
  task: Task;
  active: Attempt;
}> {
  const world = createWorld();
  await world.keep({ attempts: [] });
  const stored = await world.deps.tasks.get('task');
  const fixed = fixAgent(stored.task, attempt('a'), assignment, pricingAt(rate));
  const next: Task = { ...structuredClone(stored.task), state: 'running', active: fixed.attempt };
  const { task } = await world.deps.tasks.save(stored, next, { event, objects: fixed.objects });
  assert.ok(task.active);
  return { world, task, active: task.active };
}

/** The first letter of each attempt with its code. */
function codes({ attempts }: Task): [string, string | undefined][] | undefined {
  return attempts?.map((item) => [item.id[0], item.code]);
}

test('an amount follows the prices of the reservation, also after a restart', async () => {
  const { world, task, active } = await reserved(2);
  assert.deepEqual(active.agent, agent);
  assert.doesNotMatch(JSON.stringify(task), /rates|SYNTHETIC/);

  // Nothing but the store is left, and no later price is asked for.
  const tasks = openTasks(world.memory);
  const used = await usageOf(tasks, task, active, usage);
  assert.deepEqual([used?.status, used?.usd, used?.edition], ['reported', 2, 'e1']);

  const { next, change, rejected } = problem(task, deadline);
  await tasks.save(await tasks.get('task'), record(next, active, used, rejected), change);
  const { task: stored } = await openTasks(world.memory).get('task');
  const [row] = stored.attempts ?? [];
  assert.deepEqual([row.id, row.code, row.revision, row.usage.usd], [id, 'deadline', stored.revision, 2]);
  assert.equal(row.price_digest, active.price_digest);

  // The first record stays, whatever is reported about the same attempt later.
  assert.deepEqual(record(stored, active, unstarted), stored);
  assert.deepEqual(closeAttempts(stored, [active]), stored);
});

test('missing or altered prices leave a gap, but an unreachable store does not', async () => {
  const { world, task, active } = await reserved(2);
  const { tasks } = world.deps;
  const name = `task/price/${id}`;
  assert.ok(world.memory.contents.has(name));
  for (const content of [Buffer.from('{}'), undefined]) {
    if (content === undefined) world.memory.contents.delete(name);
    else world.memory.contents.set(name, content);
    const used = await usageOf(tasks, task, active, usage);
    assert.deepEqual([used?.status, used?.usd, used?.models?.[0].gaps], ['reported', undefined, ['basis']]);
  }

  const unreachable = openTasks({
    ...world.memory,
    object: async () => Promise.reject(new StoreError('database')),
  });
  await assert.rejects(usageOf(unreachable, task, active, usage), { code: 'database' });
});

test('neither an earlier task nor a verification gets a record', async () => {
  const world = createWorld();
  const earlier = await world.keep();
  const plain = attempt('a');
  assert.deepEqual(fixAgent(earlier, plain, assignment, pricingAt(2)), { attempt: plain, objects: [] });
  const recorded = { ...earlier, attempts: [] };
  assert.deepEqual(fixAgent(recorded, plain, undefined, pricingAt(2)), { attempt: plain, objects: [] });

  const cases: [Task, Attempt][] = [
    [earlier, attempt('a', { agent })],
    [recorded, plain],
  ];
  for (const [task, active] of cases) {
    assert.equal(await usageOf(world.deps.tasks, task, active, usage), undefined);
    assert.deepEqual(record(task, active, unstarted), task);
    assert.deepEqual(closeAttempts(task, [active]), task);
  }
});

test('a transition tells whether the result was adopted, whatever the task waits for', async () => {
  const active = attempt('a', { agent });
  const task = await createWorld().keep({ state: 'running', attempts: [], active });
  const cases: [Transition, string | undefined][] = [
    // A person has to go on, but the result itself was adopted.
    [finish({ ...structuredClone(task), problem: deadline }, 'blocked', event), undefined],
    [problem(task, refusal), refusal.code],
    [problem(task, { code: 'invalid_output', message: '' }), 'invalid_output'],
    [postpone(task, refusal), refusal.code],
  ];
  for (const [{ next, rejected }, expected] of cases) {
    const { attempts } = record(next, active, unstarted, rejected);
    assert.deepEqual([attempts?.length, attempts?.[0].code], [1, expected]);
    assert.deepEqual(attempts?.[0].usage, { status: 'unstarted', usd: 0 });
  }
});

test('whatever was sent and never answered is closed with an unknown amount', async () => {
  const active = shared('a', { agent });
  const peers = [shared('b', { agent }), shared('c', { agent, confirmed: false, dispatched: false })];
  const row: AttemptRecord = {
    id,
    revision: 1,
    stage: 'implement',
    digest: 'd1',
    agent,
    started: 1,
    usage: { status: 'reported', usd: 2 },
  };
  const cases: [Partial<NewTask>, [string, string | undefined][]][] = [
    // The problem is only that of the attempt that ran out of time.
    [
      { after: 'blocked', problem: deadline, active, peers },
      [
        ['a', 'deadline'],
        ['b', 'unknown'],
      ],
    ],
    // A person has stopped it, and the problem is an earlier one.
    [{ after: 'canceled', problem: refusal, active }, [['a', 'unknown']]],
    // The answer broke the contract, and the environment is used again.
    [{ after: 'queued', problem: { code: 'invalid_output', message: '' }, active }, [['a', 'invalid_output']]],
    [{ after: 'blocked', problem: deadline, active, attempts: [row] }, [['a', undefined]]],
    [{ after: 'blocked', problem: deadline, active: { ...active, dispatched: false } }, []],
  ];
  for (const [changes, expected] of cases) {
    const world = createExecution();
    const { task } = await world.keep({ state: 'cleaning', workspace: space, attempts: [], ...changes });
    const { next } = await clean(world.deps, task, pinned);
    assert.deepEqual(codes(next), expected);
    for (const { usage: recorded } of next.attempts ?? []) {
      if (recorded.status !== 'reported') assert.deepEqual(recorded, { status: 'unobserved' });
    }
    // Otherwise a task at the limit of the store could never give up its environment.
    assert.ok(JSON.stringify(next).length < JSON.stringify(task).length);
  }
});

test('attempts in separate environments do not take over the problem of another one', async () => {
  const separate: Pinned = { ...pinned, backend: { kind: 'docker', image: 'worker' } };
  const world = createExecution(separate);
  world.outside.inspect = async (spec) => ({ id: spec.id, phase: 'missing' });
  const group = { active: attempt('a', { agent }), peers: [attempt('b', { agent })] };
  const { task } = await world.keep({
    state: 'cleaning',
    after: 'blocked',
    problem: refusal,
    attempts: [],
    ...group,
  });
  const closed = [
    ['a', 'provider_auth'],
    ['b', 'unknown'],
  ];
  const first = (await clean(world.deps, task, separate)).next;
  assert.deepEqual(codes(first), closed);
  const second = (await clean(world.deps, first, separate)).next;
  assert.deepEqual([second.active, codes(second)], [undefined, closed]);

  // If the task goes on, so does the other attempt.
  const { next } = await clean(world.deps, { ...task, after: 'queued', problem: undefined }, separate);
  assert.deepEqual([next.active, codes(next)], [group.peers[0], [['a', 'unknown']]]);
});

test('a canceled attempt keeps its record after the environment is gone', async () => {
  const world = createWorld();
  const active = attempt('a', { agent });
  await world.keep({ state: 'stopping', after: 'canceled', attempts: [], active });
  world.outside.inspect = async (spec) => ({ id: spec.id, phase: 'missing' });
  assert.equal(await step(world.deps, 'task', 0), 'stored');
  const task = await world.current();
  assert.deepEqual([task.state, task.active, codes(task)], ['canceled', undefined, [['a', 'unknown']]]);
  assert.equal(task.attempts?.[0].revision, task.revision);
});

test('of a state that is too large, only the record of its own attempt is kept', async () => {
  const active = attempt('a', { agent });
  const task = await createWorld().keep({ state: 'running', attempts: [], active });
  const adopted = finish(structuredClone(task), 'ready', event);
  const unsaved = record(adopted.next, active, { status: 'reported', usd: 2, edition: 'e1' });
  const kept = keepRecord(task, unsaved, id, 'too_large');
  assert.deepEqual(kept.attempts, [{ ...unsaved.attempts?.[0], code: 'too_large' }]);
  assert.equal(kept.state, 'running');
  assert.deepEqual(keepRecord(kept, unsaved, id, 'too_large'), kept);
  for (const other of ['b'.repeat(32), undefined]) {
    assert.deepEqual(keepRecord(task, unsaved, other, 'too_large'), task);
  }
});
