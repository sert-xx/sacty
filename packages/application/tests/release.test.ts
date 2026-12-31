import assert from 'node:assert/strict';
import test from 'node:test';

import type { PinnedProject, UnmetRecord } from '@sacty/contracts/task';
import { startRun, withoutOperation } from '@sacty/domain/behavior';
import { criteria } from '@sacty/domain/task';

import { evidence } from '../src/evidence.js';
import { confirmedVersion, publishedVersion } from '../src/release.js';
import { createWorld, stock, version } from './decisions/support.js';

const comparison = { command: ['node', 'probe.mjs'], input: '出庫数' };

/** An accepted version whose decision has also answered a measurement. */
async function measured(project: PinnedProject) {
  // A measurement is bound to the checks of the version, so it can only follow them.
  const verified = await createWorld(project).judged();
  const world = createWorld(project);
  const start = startRun(verified, criteria(verified), comparison, world.pinned.backend.image);
  const run = withoutOperation(start, 'probe');
  const answer = { ref: 'comparison-1', use: 'dismiss', reason: '別の検証で確認しました' } as const;
  const task = await world.judged({ behavior: [run] }, { responses: [answer] });
  const { contents } = world.memory;
  contents.set('task/behavior/probe', evidence('behavior/probe', run).data);
  const deps = { tasks: world.tasks, settings: world.outside.settings };
  return { contents, release: () => confirmedVersion(deps, task) };
}

test('a version is only released with the measurement that its decision relied on', async () => {
  const { contents, release } = await measured({ ...stock, comparison });
  assert.deepEqual(await release(), version);
  contents.set('task/behavior/probe', Buffer.from('{}'));
  await assert.rejects(release(), { code: 'snapshot' });
  contents.delete('task/behavior/probe');
  await assert.rejects(release(), { code: 'snapshot' });
});

test('a measurement that the project never registered is no evidence', async () => {
  const { release } = await measured(stock);
  await assert.rejects(release(), { code: 'snapshot' });
});

test('a passed version is not released while required work is unmet', async () => {
  const world = createWorld();
  const deps = { tasks: world.tasks, settings: world.outside.settings };
  const task = await world.judged();
  assert.deepEqual(await confirmedVersion(deps, task), version);
  const unmet: UnmetRecord = {
    id: 'decide',
    stage: 'decide',
    items: [{ feature: '在庫API', reason: '最新の値が必要', done: '', remaining: '現在の在庫数を照会する' }],
  };
  await assert.rejects(confirmedVersion(deps, { ...task, unmet }), { code: 'not_ready' });
});

test('a version that nobody has passed is not released', async () => {
  const world = createWorld();
  const deps = { tasks: world.tasks, settings: world.outside.settings };
  const task = await world.judged({}, { verdict: 'unsure', action: '表示の文言を確認してください' });
  await assert.rejects(confirmedVersion(deps, task), { code: 'not_ready' });
  await assert.rejects(publishedVersion(deps, task), { code: 'not_ready' });
});

test('a stopped version is only read to compare what is already published', async () => {
  const outputs = [{ ref: 'task@1', kind: 'trial', digest: 'd', title: '検証済み' }] as const;
  const world = createWorld();
  const deps = { tasks: world.tasks, settings: world.outside.settings };
  const task = await world.judged({ outputs: [...outputs] });
  assert.deepEqual(await publishedVersion(deps, task), { version, stopped: false });
  const held = await world.share('task@1', 'stop');
  await assert.rejects(confirmedVersion(deps, held), { code: 'sharing' });
  assert.deepEqual(await publishedVersion(deps, held), { version, stopped: true });
});
