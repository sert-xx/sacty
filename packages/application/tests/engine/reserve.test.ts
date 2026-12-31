import assert from 'node:assert/strict';
import test from 'node:test';

import { digest, sha256 } from '@sacty/contracts/digest';
import type { Pricing } from '@sacty/contracts/pricing';
import type { Assignment, Pinned } from '@sacty/contracts/task';
import { earlyObserver } from '@sacty/domain/task';

import { canOverlap, demand, reserve, reserveObservers } from '../../src/engine/reserve.js';
import type { NewTask } from '../../src/tasks.js';
import { candidate, createExecution, pinned, shared, space, transitionOf } from './execution-support.js';

const checks = pinned.project.checks.map((command) => ({
  command,
  exit: 0,
  output: '',
  truncated: false,
  duration_ms: 1,
}));
const verified: Partial<NewTask> = { checks, checked: candidate.digest, check_seal: digest(checks) };

/** Three assignments of one group. The first one is done. */
const divided: Partial<NewTask> = {
  stage: 'implement',
  candidate: undefined,
  work_order: {
    trigger: '同時に進める',
    schedule: { reason: '互いに独立している', groups: [['表示', '集計', '出力']] },
    group: 1,
  },
  parts: [{ id: 'c'.repeat(32), digest: 'done' }, {}, {}],
};

test('a reservation records everything that a restart needs to find the environment', async () => {
  const world = createExecution();
  const { task } = await world.keep({ state: 'queued' });
  const { next, change } = transitionOf(reserve(world.deps, world.turn(task)));
  const { active, workspace } = next;
  assert.equal(change.event.kind, 'reserved');
  assert.deepEqual([next.state, next.runs, next.peers], ['running', 1, undefined]);
  assert.deepEqual([active?.started, active?.deadline], [2_000, 122_000]);
  assert.deepEqual([active?.created, active?.dispatched, active?.confirmed], [false, false, false]);
  assert.equal(active?.digest, candidate.digest);
  assert.equal(active?.spec.ttl_seconds, 180);
  assert.equal(active?.spec.runtime, workspace?.spec.runtime);
  assert.deepEqual([workspace?.loaded, workspace?.expires], [false, 1_802_000]);
});

test('the next attempt gets its own identity in the same environment', async () => {
  const world = createExecution();
  const { task } = await world.keep({ state: 'queued', workspace: space });
  const { next } = transitionOf(reserve(world.deps, world.turn(task)));
  const { id, runtime, instance, stage } = next.active?.spec ?? {};
  assert.deepEqual([runtime, instance, stage], [space.spec.runtime, space.spec.instance, 'verify']);
  assert.notEqual(id, space.spec.id);
  assert.deepEqual(next.workspace, space);
});

test('without a shared environment, every attempt has its own', async () => {
  const separate: Pinned = { ...pinned, backend: { kind: 'docker', image: 'worker' } };
  const world = createExecution(separate);
  const { task } = await world.keep({ state: 'queued' });
  const { next } = transitionOf(reserve(world.deps, world.turn(task)));
  assert.equal(next.workspace, undefined);
  assert.equal(next.active?.spec.runtime, undefined);
});

test('an environment that ends too early is replaced before anything is sent', async () => {
  const world = createExecution();
  const { task } = await world.keep({ state: 'queued', workspace: { ...space, expires: 182_000 } });
  const { next, change } = transitionOf(reserve(world.deps, world.turn(task)));
  assert.equal(change.event.kind, 'rotate');
  assert.deepEqual([next.state, next.after, next.runs], ['cleaning', 'queued', 0]);
  assert.equal(next.workspace?.retire, true);
  assert.equal(next.active?.spec.runtime, space.spec.runtime);
});

test('open assignments and missing observers use as many slots as they get', async () => {
  const world = createExecution();
  const { task: parts } = await world.keep({ state: 'queued', ...divided });
  assert.equal(demand(parts), 2);
  const both = transitionOf(reserve(world.deps, world.turn(parts, 3))).next;
  assert.deepEqual([both.active?.part, both.peers?.map(({ part }) => part), both.runs], [2, [3], 2]);
  assert.equal(new Set([both.active, ...(both.peers ?? [])].map((attempt) => attempt?.spec.runtime)).size, 1);

  const other = createExecution();
  const { task: observed } = await other.keep({ state: 'queued', stage: 'observe', ...verified });
  assert.equal(demand(observed), 3);
  const { next } = transitionOf(reserve(other.deps, other.turn(observed, 2)));
  assert.deepEqual([next.active?.lens, next.peers?.map(({ lens }) => lens)], ['acceptance', ['scope']]);
  assert.equal(reserve(other.deps, other.turn(observed, 0)), 'waiting');
});

test('every agent is fixed with its prices, also for a choice, and a verification has neither', async () => {
  const role: Assignment = { agent: { provider: 'codex' }, auth: { mode: 'subscription' } };
  const roles = { choose: role, respond: role, observe: role, decide: role };
  const pricing: Pricing = { edition: 'e1', sources: {}, common: { codex: {}, claude: {} } };
  const cases: [Partial<NewTask>, number][] = [
    [{ stage: 'choose', candidate: undefined }, 1],
    [{ stage: 'respond', candidate: undefined }, 1],
    [{ stage: 'observe', ...verified }, 3],
    [{}, 0],
  ];
  for (const [changes, count] of cases) {
    const world = createExecution({ ...pinned, roles });
    const { task } = await world.keep({ state: 'queued', attempts: [], ...changes });
    const turn = world.turn(task, 3);
    turn.settings.config.pricing = pricing;
    const { next, change } = transitionOf(reserve(world.deps, turn));
    const attempts = [next.active, ...(next.peers ?? [])];
    const fixed = attempts.flatMap((attempt) => (attempt?.agent === undefined ? [] : [attempt]));
    assert.equal(fixed.length, count, task.stage);
    const { objects = [] } = change;
    assert.deepEqual(
      objects.map(({ name, data }) => [name, sha256(data)]),
      fixed.map(({ price_digest, spec }) => [`price/${spec.id}`, price_digest]),
    );
    for (const { agent } of fixed) assert.deepEqual(agent, { provider: 'codex', auth: 'subscription' });
  }
});

test('a state that does not permit the stage starts nothing', async () => {
  const cases: Record<string, Partial<NewTask>> = {
    'a decision without reports': { stage: 'decide', ...verified },
    'observers without a verification': { stage: 'observe' },
    'reviewers beside an orchestrator': { stage: 'review', ...verified },
    'an inspection of a change': { inspecting: true },
    'a change of notes': { notes_only: true },
    'finished assignments': { ...divided, parts: [{ id: 'c' }, { id: 'd' }, { id: 'e' }] },
    'an attempt that still exists': { active: shared('a') },
  };
  for (const [name, changes] of Object.entries(cases)) {
    const world = createExecution();
    const { task } = await world.keep({ state: 'queued', ...changes });
    assert.throws(() => reserve(world.deps, world.turn(task)), { code: 'snapshot' }, name);
  }
});

test('observers start beside the last check, within the slots and the limit', async () => {
  const world = createExecution();
  const { task } = await world.keep({ workspace: space, active: shared('a') });
  assert.ok(canOverlap(task, pinned));
  assert.equal(reserveObservers(world.deps, world.turn(task), 0), 'waiting');
  assert.equal(reserveObservers(world.deps, world.turn(task, 0), 1), 'spare');

  const { next } = transitionOf(reserveObservers(world.deps, world.turn(task, 2), 1));
  const { active, peers = [] } = next;
  assert.deepEqual([next.stage, next.runs, active], ['verify', 2, shared('a')]);
  assert.deepEqual(
    peers.map(({ lens, verify_id, spec }) => [lens, verify_id, spec.stage, spec.instance]),
    ['acceptance', 'scope'].map((lens) => [lens, active?.spec.id, 'observe', space.spec.instance]),
  );
  // Each observer is accepted only beside the verification that it belongs to.
  const [first] = peers;
  assert.ok(active !== undefined && earlyObserver({ ...next, active: first, peers: [active] }));

  const { next: full } = transitionOf(reserveObservers(world.deps, world.turn(next, 9), 1));
  assert.deepEqual(
    full.peers?.map(({ lens }) => lens),
    ['acceptance', 'scope', 'maintenance'],
  );
  world.outside.concurrency = 3;
  assert.equal(reserveObservers(world.deps, world.turn(next, 9), 1), 'spare');
});

test('an observer does not start early if its report could not be used', async () => {
  const cases: Record<string, Partial<NewTask>> = {
    'a postponed problem': { deferred_problem: { code: 'cli', message: '' } },
    'failed early observations': { observer_retries: { acceptance: '', scope: '', maintenance: '' } },
    'an environment that ends too early': { workspace: { ...space, expires: 182_000 } },
    'an environment to be removed': { workspace: { ...space, retire: true } },
    'a verified version': verified,
    'fixed rules instead of an orchestrator': { agent_names: { respond: 'lead' } },
  };
  for (const [name, changes] of Object.entries(cases)) {
    const world = createExecution();
    const { task } = await world.keep({ workspace: space, active: shared('a'), ...changes });
    assert.equal(reserveObservers(world.deps, world.turn(task), 1), 'waiting', name);
  }

  const world = createExecution();
  const { task } = await world.keep({ workspace: space, active: shared('a') });
  const single: Pinned = { ...pinned, project: { ...pinned.project, checks: [['node', '--test']] } };
  assert.equal(canOverlap(task, single), false);
  const disabled: Pinned = { ...pinned, project: { ...pinned.project, overlap_observations: false } };
  assert.equal(canOverlap(task, disabled), false);
});
