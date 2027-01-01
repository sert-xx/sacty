import assert from 'node:assert/strict';
import test from 'node:test';

import { digest } from '@sacty/contracts/digest';
import type { Brief } from '@sacty/contracts/policy';
import type { Task } from '@sacty/contracts/task';
import type { Delta, Files } from '@sacty/contracts/worktree';

import { evidence } from '../../src/evidence.js';
import { mergeWork } from '../../src/parts.js';
import { createWorld, type World } from './support.js';

const brief: Brief = {
  goal: '在庫がない商品も表示する',
  criteria: ['在庫がなければ 0 を表示する'],
  approach: ['表示を直す', '試験を足す'],
  excludes: [],
  question: '',
  parallel: true,
};
const base: Files = { 'src/stock.ts': { data: 'MQ==' }, 'src/view.ts': { data: 'MQ==' } };
const change: Delta = { 'src/stock.ts': { data: 'MA==' } };

/** Two assignments, of which one has been handed in. */
function divided(world: World, changes: Partial<Task> = {}): Promise<Task> {
  const finished = { id: 'first', digest: digest(change), summary: '0 を表示した' };
  return world.keep(
    {
      state: 'paused',
      stage: 'implement',
      brief,
      source_digest: digest(base),
      parts: [finished, {}],
      ...changes,
    },
    [evidence('base', base), evidence('part/first', change)],
  );
}

test('another plan keeps only the finished work', async () => {
  const world = createWorld();
  const task = await divided(world);
  const next = await world.act(task, { kind: 'replan', note: '表示と\n試験を分けない' });
  assert.equal(next.state, 'queued');
  assert.equal(next.stage, 'replan');
  assert.equal(next.parts, undefined);
  assert.deepEqual(next.brief, brief);
  assert.equal(next.guidance, '表示と\n試験を分けない');
  assert.deepEqual(next.work_order, { trigger: '表示と 試験を分けない', completed: '0 を表示した' });
  assert.ok(next.merge?.id);
  assert.deepEqual(await world.tasks.read(next, `merge/${next.merge.id}`, next.merge.digest), change);
  assert.equal(next.candidate, undefined);
});

test('altered or incomplete work is never merged', async () => {
  const world = createWorld();
  const task = await divided(world);
  const { contents } = world.memory;
  for (const name of ['base', 'part/first']) {
    const original = contents.get(`task/${name}`);
    assert.ok(original);
    contents.set(`task/${name}`, Buffer.from('{}'));
    await assert.rejects(world.act(task, { kind: 'replan', note: '分け直す' }), { code: 'snapshot' }, name);
    contents.set(`task/${name}`, original);
  }
  assert.deepEqual((await world.tasks.get(task.id)).task, task);

  const other = createWorld();
  const mismatched = await divided(other, { parts: [{}, {}, {}] });
  await assert.rejects(other.act(mismatched, { kind: 'replan', note: '分け直す' }), { code: 'snapshot' });
});

test('a reason that no later worker could read is refused', async () => {
  const world = createWorld();
  const task = await divided(world);
  await assert.rejects(world.act(task, { kind: 'replan', note: '分け\u0007直す' }), { code: 'invalid' });
});

test('a disputed file returns to its start and equal changes are merged', () => {
  const start = { base, files: base };
  const view: Delta = { 'src/view.ts': { data: 'Mg==' } };
  assert.deepEqual(mergeWork(start, [change, { ...change, ...view }]), {
    delta: { ...change, ...view },
    problems: [],
  });

  // A third result cannot settle the dispute between the first two.
  const other: Delta = { 'src/stock.ts': null };
  const { delta, problems } = mergeWork(start, [change, { ...other, ...view }, change]);
  assert.deepEqual(delta, view);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /src\/stock\.ts/);
});

test('files and directories of the same name return everything to the start', () => {
  const start = { base, files: base };
  const file: Delta = { 'src/new': { data: 'MA==' } };
  const directory: Delta = { 'src/new/item.ts': { data: 'MA==' } };
  const { delta, problems } = mergeWork(start, [file, directory]);
  assert.deepEqual(delta, {});
  assert.equal(problems.length, 1);
});
