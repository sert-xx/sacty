import assert from 'node:assert/strict';
import test from 'node:test';

import { StoreError } from '@sacty/contracts/store';
import type { Baseline, Pinned, Task } from '@sacty/contracts/task';
import { baselineKey } from '@sacty/domain/project';

import { prepare } from '../../src/engine/prepare.js';
import { evidence } from '../../src/evidence.js';
import {
  attempt,
  candidate,
  check,
  createWorld,
  imageId,
  lint,
  named,
  prepared,
  unit,
  web,
  type World,
} from './environment-support.js';

const byName = (pinned: Pinned): void => {
  pinned.backend.image = web.image;
};

/** An earlier task that has checked the same base. */
async function proven({ draft, keep, pinned }: World): Promise<Baseline> {
  const task = draft({ id: 'earlier', state: 'delivered' });
  const key = baselineKey(task, pinned);
  const baseline: Baseline = { owner: 'earlier', key, checks: [check(unit), check(lint)], passed: true };
  await keep({ ...task, environment: { ...prepared, baseline } }, [evidence(`baseline/${key}`, baseline)]);
  return baseline;
}

test('the name of an image is replaced by its content before anything runs', async () => {
  const world = createWorld(byName);
  const task = await world.keep(world.draft({ stage: 'implement', environment: named }));
  const before = structuredClone(task);
  const fixed = await prepare(world.deps, world.turn(task));
  assert.ok(fixed);
  assert.deepEqual(task, before);
  assert.equal(fixed.change.event.kind, 'environment_ready');

  const saved = await world.save(task, fixed);
  assert.equal(saved.state, 'queued');
  assert.deepEqual(saved.environment, prepared);
  const pinned = await world.deps.tasks.pinned(saved);
  assert.deepEqual(pinned.backend, { kind: 'docker', image: imageId });

  // The next step checks the unchanged base in exactly this image.
  const started = await prepare(world.deps, world.turn(saved, pinned));
  assert.equal(started?.change.event.kind, 'baseline_start');
  assert.equal(started?.next.stage, 'verify');
  assert.equal(started?.next.environment?.checking, true);
});

test('a missing image waits for the operator, but an interruption changes nothing', async () => {
  const world = createWorld(byName);
  const task = world.draft({ stage: 'implement', environment: named });
  const resolve = async (): Promise<never> => {
    throw new Error('指定イメージがありません');
  };
  const deps = { ...world.deps, images: { ...world.deps.images, resolve } };
  const held = await prepare(deps, world.turn(task));
  assert.equal(held?.next.state, 'blocked');
  assert.deepEqual(held?.next.problem, { code: 'environment', message: '指定イメージがありません' });
  assert.equal(held?.next.environment?.resolved, undefined);
  assert.equal(held?.change.objects?.length ?? 0, 0);
  await assert.rejects(prepare(deps, world.turn(task), AbortSignal.abort()), { name: 'AbortError' });
});

test('an environment of another base or other settings is never used', async () => {
  const world = createWorld();
  const foreign: Partial<Task>[] = [
    { base: 'decade' },
    { environment: { ...prepared, image: 'web:next' } },
    { environment: { ...prepared, name: 'other' } },
  ];
  for (const changes of foreign) {
    const task = world.draft({ stage: 'implement', ...changes });
    await assert.rejects(prepare(world.deps, world.turn(task)), { code: 'snapshot' });
  }
  const unset = structuredClone(world.pinned);
  delete unset.environment;
  await assert.rejects(prepare(world.deps, world.turn(world.draft(), unset)), { code: 'snapshot' });
});

test('only a confirmed baseline of the same settings replaces the checks', async () => {
  const world = createWorld();
  const baseline = await proven(world);
  const task = world.draft({ stage: 'implement' });
  const start = async (current = task, pinned = world.pinned) => {
    const transition = await prepare(world.deps, world.turn(current, pinned));
    assert.ok(transition);
    return transition;
  };

  const reused = await start();
  assert.equal(reused.change.event.kind, 'baseline_reused');
  assert.deepEqual(reused.next.environment, { ...prepared, baseline });
  assert.equal(reused.next.stage, 'implement');

  const tag = { ...prepared, resolved: { reference: web.image, id: web.image } };
  assert.equal((await start({ ...task, environment: tag })).change.event.kind, 'baseline_start');
  const isolated: Pinned = { ...world.pinned, backend: { ...world.pinned.backend, network: 'none' } };
  assert.equal((await start(task, isolated)).change.event.kind, 'baseline_start');

  const store = { ...world.deps.store, objectOwner: async () => Promise.reject(new StoreError('database')) };
  await assert.rejects(prepare({ ...world.deps, store }, world.turn(task)), { code: 'database' });

  world.memory.contents.set(`earlier/baseline/${baseline.key}`, Buffer.from('{}'));
  assert.equal((await start()).change.event.kind, 'baseline_start');
});

test('a baseline that ran under other settings is repeated', async () => {
  const world = createWorld();
  const outdated: Baseline = { owner: 'task', key: 'other', checks: [check(unit)], passed: false };
  const task = world.draft({ stage: 'implement', environment: { ...prepared, baseline: outdated } });
  const started = await prepare(world.deps, world.turn(task));
  assert.equal(started?.change.event.kind, 'baseline_start');
  assert.ok(started && !Object.hasOwn(started.next.environment ?? {}, 'baseline'));

  // Even a failure holds as long as the settings are the same.
  const key = baselineKey(task, world.pinned);
  const current = world.draft({
    stage: 'implement',
    environment: { ...prepared, baseline: { ...outdated, key } },
  });
  assert.equal(await prepare(world.deps, world.turn(current)), undefined);
});

test('nothing is prepared without an environment, during a choice or after a change', async () => {
  const world = createWorld();
  const settled: Partial<Task>[] = [
    { environment: undefined, stage: 'implement' },
    { environment: named, stage: 'choose', active: attempt('choose', 'choose') },
    { stage: 'respond' },
    { stage: 'implement', candidate },
  ];
  for (const changes of settled) {
    assert.equal(await prepare(world.deps, world.turn(world.draft(changes))), undefined);
  }
});
