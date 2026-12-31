import assert from 'node:assert/strict';
import test from 'node:test';

import type { PullRequestStatus, Task } from '@sacty/contracts/task';
import { actions } from '@sacty/domain/task';

import { createDecisions } from '../../src/decisions.js';
import { publishUnattended } from '../../src/decisions/publication.js';
import { requester, reviewer } from '../support.js';
import { createWorld, draftHead, draftUrl, type World } from './support.js';

const { signal } = new AbortController();
const foreign = 'd'.repeat(40);
const published: Partial<Task> = {
  pr_first: true,
  state: 'published',
  action_at: 0,
  published_url: draftUrl,
  pr_head: draftHead,
  pr_status: 'open',
};

/** The settings permit a draft before anyone has approved the change. */
function permitted(): World {
  const world = createWorld();
  world.config.pr_first = ['example/stock'];
  return world;
}

async function current({ tasks }: World): Promise<Task> {
  return (await tasks.get('task')).task;
}

test('a verified change becomes a draft without an approval here', async () => {
  const world = permitted();
  const ready = await world.judged({ pr_first: true });
  await assert.rejects(world.act(ready, { kind: 'accept' }), { code: 'action' });

  const task = await world.act(ready, { kind: 'publish' });
  assert.deepEqual([task.state, task.published_url], ['published', draftUrl]);
  assert.deepEqual([task.pr_head, task.pr_status], [draftHead, 'open']);
  assert.deepEqual(task.candidate, ready.candidate);
  assert.equal(world.releases[0].task.state, 'publishing');
  assert.deepEqual(
    world.memory.events.slice(1).map(({ kind }) => kind),
    ['publishing', 'published'],
  );
  await assert.rejects(world.act(task, { kind: 'accept' }), { code: 'action' });
  await assert.rejects(world.act(ready, { kind: 'publish' }), { code: 'conflict' });
  assert.equal(world.releases.length, 1);
});

test('a task with an approval here is published without a look at the pull request', async () => {
  const world = permitted();
  world.outside.inspect = async () => assert.fail('この方式では照合しません');
  const task = await world.act(await world.judged({ state: 'approved' }), { kind: 'publish' });
  assert.deepEqual([task.state, 'pr_head' in task, 'pr_status' in task], ['published', false, false]);
  assert.deepEqual(actions(task), []);
});

test('without a permission for exactly this repository, nothing can create a draft', async () => {
  for (const list of [undefined, [], ['Example/stock'], ['example/stock-tools', 'example/stoc']]) {
    for (const [state, kind] of [
      ['ready', 'publish'],
      // Without a draft, a reconciliation would create it.
      ['publishing', 'reconcile'],
    ] as const) {
      const world = createWorld();
      world.config.pr_first = list;
      const task = await world.judged({ pr_first: true, state, action_at: 0 });
      await assert.rejects(world.act(task, { kind }), { code: 'scope', message: /pr_first/ });
      assert.equal(world.releases.length, 0);
      assert.deepEqual(await current(world), task);
    }
  }
});

test('without a way to look at the pull request, no draft is created', async () => {
  const world = permitted();
  const { id, revision } = await world.judged({ pr_first: true });
  const github = { ...world.deps.github, inspectPullRequest: undefined };
  const decisions = createDecisions({ ...world.deps, github });
  await assert.rejects(decisions.act(id, { kind: 'publish', revision }, requester), {
    code: 'external',
    message: /照合できない/,
  });
  assert.equal(world.releases.length, 0);
});

test('a refused draft leaves a change that nobody has approved', async () => {
  const world = permitted();
  world.outside.publish = async () => {
    throw Object.assign(new Error('GitHub が拒否しました'), { code: 'refused' });
  };
  const ready = await world.judged({ pr_first: true });
  await assert.rejects(world.act(ready, { kind: 'publish' }), { code: 'external' });
  const held = await current(world);
  assert.deepEqual(
    [held.state, held.problem],
    ['ready', { code: 'publish', message: 'GitHub が拒否しました' }],
  );
  assert.deepEqual([actions(held).includes('publish'), actions(held).includes('accept')], [true, false]);

  world.outside.publish = async () => draftUrl;
  const task = await world.act(held, { kind: 'publish' });
  assert.deepEqual([task.state, task.problem], ['published', undefined]);
});

test('a draft whose head nobody could see is completed by a reconciliation', async () => {
  const world = permitted();
  const { inspect } = world.outside;
  world.outside.inspect = async () => {
    throw new Error('connect ECONNREFUSED 192.0.2.1:443');
  };
  const open = await world.act(await world.judged({ pr_first: true }), { kind: 'publish' });
  assert.deepEqual([open.state, open.published_url], ['published', draftUrl]);
  assert.deepEqual([open.pr_head, open.pr_status], [undefined, undefined]);
  const { detail } = world.memory.events.at(-1) ?? { detail: '' };
  assert.match(detail, /未確認.*照合/);
  assert.doesNotMatch(detail, /192\.0\.2\.1/);

  world.outside.inspect = inspect;
  const task = await world.act(open, { kind: 'reconcile' });
  assert.deepEqual([task.pr_head, task.pr_status], [draftHead, 'open']);
  assert.equal(world.releases.length, 1);
});

test('only the merge of the published version is noted as its approval', async () => {
  const cases: [head: string, found: PullRequestStatus, expected: PullRequestStatus][] = [
    [draftHead, 'closed', 'closed'],
    [draftHead, 'changed', 'changed'],
    [foreign, 'open', 'changed'],
    [foreign, 'merged', 'changed'],
    [draftHead, 'merged', 'merged'],
  ];
  for (const [head, status, expected] of cases) {
    // A look creates nothing, so it does not need the permission for that.
    const world = createWorld();
    const label = `${head[0]} ${status}`;
    const task = await world.judged(published);
    world.outside.inspect = async (release, url) => {
      assert.deepEqual([release.task.pr_head, url], [draftHead, draftUrl]);
      // People mark it as ready before they merge it. That neither approves nor changes the version.
      return { head, status, draft: false };
    };
    const seen = await world.act(task, { kind: 'reconcile' }, undefined, reviewer);
    assert.deepEqual([seen.state, seen.pr_status, seen.pr_head], ['published', expected, draftHead], label);
    assert.equal(world.memory.events.at(-1)?.kind, expected === 'merged' ? 'merged' : 'pr_checked', label);
    assert.deepEqual(seen.acts, [{ revision: 2, by: reviewer }], label);
    assert.equal(world.releases.length, 0, label);

    // Nothing takes back a merge.
    const again = world.act(seen, { kind: 'reconcile' });
    if (expected === 'merged') await assert.rejects(again, { code: 'action' });
    else assert.deepEqual(await again, seen, label);
  }
});

test('a look without news or without an answer stores nothing', async () => {
  const world = createWorld();
  const task = await world.judged(published);
  assert.deepEqual(await world.act(task, { kind: 'reconcile' }), task);
  world.outside.inspect = async () => {
    throw new Error('GitHub の操作を確認できません');
  };
  await assert.rejects(world.act(task, { kind: 'reconcile' }), { code: 'external' });
  assert.deepEqual(await current(world), task);
});

test('a merge that happened while the outcome was unknown is found as well', async () => {
  const world = permitted();
  const task = await world.judged({ pr_first: true, state: 'publishing', action_at: 0 });
  world.outside.inspect = async () => ({ head: draftHead, status: 'merged', draft: false });
  const merged = await world.act(task, { kind: 'reconcile' });
  assert.deepEqual([merged.state, merged.pr_status, merged.pr_head], ['published', 'merged', draftHead]);
  assert.equal(world.memory.events.at(-1)?.kind, 'merged');
});

test('a person who is faster than the scheduler wins, and nothing is published', async () => {
  const world = permitted();
  const ready = await world.judged({ pr_first: true });
  const settings = async () => {
    await world.act(ready, { kind: 'cancel' });
    return world.outside.settings();
  };
  await assert.rejects(publishUnattended({ ...world.deps, settings }, ready.id, signal), { code: 'conflict' });
  assert.equal((await current(world)).state, 'canceled');
  assert.equal(world.releases.length, 0);
});

test('unreadable settings do not count as a failed publication', async () => {
  const world = permitted();
  const ready = await world.judged({ pr_first: true });
  world.outside.settings = async () => {
    throw new Error('設定を読めません');
  };
  await assert.rejects(publishUnattended(world.deps, ready.id, signal), { code: 'external' });
  assert.deepEqual(await current(world), ready);
});
