import assert from 'node:assert/strict';
import test from 'node:test';

import type { Backend, Bundle, Config } from '@sacty/contracts/config';
import { StoreError } from '@sacty/contracts/store';
import type { ContextSnapshot, Pinned, Selection } from '@sacty/contracts/task';

import { packBackends, packObjects, packOf, readPack } from '../src/pack.js';
import { openTasks } from '../src/tasks.js';
import { pack, packed, plainPack } from './pack-support.js';
import { memoryStore, newTask, pinnedSettings } from './support.js';

const first = packed(pack);
const second = packed(plainPack);
const packs = { [first.name]: pack, [second.name]: plainPack };

/** Two stages with the same skills, in an environment that all attempts share. */
const pinned: Pinned = {
  ...pinnedSettings(60),
  backend: { kind: 'docker', image: 'worker', workspace: 'task' },
  context: { plan: first.material, implement: first.material },
};

test('every pack that a task can need is stored once', () => {
  const snapshot = (stages: Bundle): ContextSnapshot => ({ stages, digest: '' });
  const contexts = { base: snapshot(pinned.context), other: snapshot({ plan: second.material }) };
  const selection: Selection = { then: 'plan', choices: [], profiles: {}, contexts, checks: [] };
  assert.deepEqual(
    packObjects({ ...pinned, selection }, packs).map(({ name }) => name),
    [`pack/${first.name}`, `pack/${second.name}`],
  );
  assert.deepEqual(packObjects(pinnedSettings(60), packs), []);
});

test('a task is not accepted without the exact files or a place for them', () => {
  assert.throws(() => packObjects(pinned, {}), { code: 'snapshot' });
  assert.throws(() => packObjects(pinned, { [first.name]: plainPack }), { code: 'snapshot' });
  const separate: Pinned = { ...pinned, backend: { kind: 'docker', image: 'worker' } };
  assert.throws(() => packObjects(separate, packs), { code: 'scope', message: /workspace: task/ });
});

test('the backends that can hold a pack are known before a request', () => {
  const shared: Backend = { kind: 'docker', image: 'worker', workspace: 'task' };
  const separate: Backend = { kind: 'docker', image: 'worker' };
  const able = (backends: Record<string, Backend>, backend: string, stages = pinned.context) =>
    packBackends({ backends, defaults: { backend } } as unknown as Config, stages);

  const mixed = { alpha: shared, plain: separate, shared };
  assert.deepEqual(able(mixed, 'alpha'), ['alpha', 'shared']);
  assert.deepEqual(able(mixed, 'shared'), ['shared', 'alpha']);
  assert.deepEqual(able(mixed, 'plain'), ['alpha', 'shared']);
  assert.deepEqual(able({ plain: separate }, 'plain'), []);
  // Nothing to tell if the choice of a backend makes no difference.
  assert.equal(able({ shared }, 'shared'), undefined);
  assert.equal(able(mixed, 'plain', { plan: { rules: [], skills: {} } }), undefined);

  // What the preview offers and what a request accepts is the same rule.
  for (const [name, backend] of Object.entries(mixed)) {
    const accept = () => packObjects({ ...pinned, backend }, packs);
    if (able(mixed, name)?.includes(name)) assert.doesNotThrow(accept);
    else assert.throws(accept, { code: 'scope' });
  }
});

test('one environment cannot hold the skills of two packs', () => {
  assert.equal(packOf({ plan: first.material, review: { rules: [], skills: {} } }), first.name);
  assert.throws(() => packOf({ plan: first.material, review: second.material }), { code: 'snapshot' });
});

test('stored files are only used if they still are those that the guidance names', async () => {
  const store = memoryStore();
  const change = { event: { kind: 'created', detail: '' }, objects: packObjects(pinned, packs) };
  const { task } = await openTasks(store).create({ key: 'key', input_hash: 'hash' }, newTask(), change);
  const read = () => readPack({ store }, task, first.name);
  assert.deepEqual(await read(), pack);

  const place = `task/pack/${first.name}`;
  for (const content of [JSON.stringify(plainPack), '{"skills/audit/SKILL.md":1}', 'null', '{']) {
    store.contents.set(place, Buffer.from(content));
    await assert.rejects(read(), { code: 'snapshot' }, content);
  }
  store.contents.delete(place);
  await assert.rejects(read(), { code: 'snapshot' });
  store.object = async () => {
    throw new StoreError('database');
  };
  await assert.rejects(read(), { code: 'database' });
});
