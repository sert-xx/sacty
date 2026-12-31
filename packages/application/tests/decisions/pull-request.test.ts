import assert from 'node:assert/strict';
import test from 'node:test';

import type { Config, Environment } from '@sacty/contracts/config';
import type { Pinned, PullRequestStatus, Task } from '@sacty/contracts/task';
import type { GitRules } from '@sacty/domain/project';
import { actions } from '@sacty/domain/task';

import { createDecisions } from '../../src/decisions.js';
import { publishUnattended } from '../../src/decisions/publication.js';
import { newTask, requester, reviewer } from '../support.js';
import { createWorld, draftHead, draftUrl, stock, type World } from './support.js';

const { signal } = new AbortController();
/** The Git that defines a project, and the code that it names as a target. */
const context = 'https://github.com/example/context';
const code = 'https://github.com/example/stock';
const foreign = 'd'.repeat(40);
const published: Partial<Task> = {
  pr_first: true,
  state: 'published',
  action_at: 0,
  published_url: draftUrl,
  pr_head: draftHead,
  pr_status: 'open',
};

async function current({ tasks }: World): Promise<Task> {
  return (await tasks.get('task')).task;
}

test('a verified change becomes a draft without an approval here', async () => {
  const world = createWorld();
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
  const world = createWorld();
  world.outside.inspect = async () => assert.fail('この方式では照合しません');
  const task = await world.act(await world.judged({ state: 'approved' }), { kind: 'publish' });
  assert.deepEqual([task.state, 'pr_head' in task, 'pr_status' in task], ['published', false, false]);
  assert.deepEqual(actions(task), []);
});

/** Both ways in which a person can cause a draft. Without one, a reconciliation would create it. */
const writes = [
  ['ready', 'publish'],
  ['publishing', 'reconcile'],
] as const;

test('without the registration of exactly this repository, nothing can create a draft', async () => {
  const withdrawals: Record<string, (config: Config) => void> = {
    'no project': (config) => (config.projects = {}),
    'no repository': (config) => (config.projects = { stock: { ...stock, github: undefined } }),
    'other repository': (config) => (config.projects = { stock: { ...stock, github: 'example/stock-tools' } }),
    'another spelling': (config) => (config.projects = { stock: { ...stock, github: 'Example/stock' } }),
    'a name that also stands for a Git': (config) => (config.registrations = { stock: context }),
    'no backend': (config) => (config.backends = {}),
  };
  for (const [name, withdraw] of Object.entries(withdrawals)) {
    for (const [state, kind] of writes) {
      const world = createWorld();
      const task = await world.judged({ pr_first: true, state, action_at: 0 });
      withdraw(world.config);
      const refusal = { code: 'scope', message: /現在の運用設定では許可されていません/ };
      await assert.rejects(world.act(task, { kind }), refusal, name);
      assert.equal(world.releases.length, 0, name);
      assert.deepEqual(await current(world), task, name);
    }
  }
});

/** A verified change for a target that a registered project defines. The settings do not name its code. */
async function registered(changes: Partial<Task> = {}) {
  const world = createWorld();
  const { config, outside, pinned } = world;
  const web: Environment = { image: 'web', checks: stock.checks };
  const definition = { url: context, commit: 'c'.repeat(40), digest: 'd'.repeat(64) };
  const fixed: Partial<Pinned> = {
    project: { ...stock, source: 'github', path: '' },
    backend: { ...pinned.backend, image: web.image },
    environment: web,
    definition: {
      ...definition,
      definition: {
        name: '在庫管理',
        context: { format: 'sacty-v1', path: '.' },
        base_environment: 'sacty-base',
        targets: { web: { repository: code } },
      },
    },
  };
  Object.assign(pinned, fixed);
  const denied = new Set<string>();
  const git: GitRules = {
    sameRepository: (a, b) => a === b,
    permission: (repository) => (denied.has(repository) ? 'denied' : 'granted'),
    permitsDirectory: () => false,
    assignsCheckout: () => false,
  };
  config.projects = {};
  config.registrations = { stock: context };
  config.environments = { web };
  outside.settings = async () => ({ config, git, revision: 0 });
  outside.publisher = () => async () => draftHead;
  const task = await world.judged({
    pr_first: true,
    remote_source: true,
    definition,
    input: { ...newTask().input, context: 'stock', target: 'web', environment: 'web' },
    environment: {
      name: 'web',
      image: web.image,
      reason: '',
      survey: { commit: 'c0ffee', files: 1, bytes: 1, tests: 0 },
    },
    ...changes,
  });
  return { ...world, denied, task };
}

test('a target of a registered project gets its draft without another list', async () => {
  const world = await registered();
  const task = await world.act(world.task, { kind: 'publish' });
  assert.deepEqual([task.state, task.published_url, task.pr_head], ['published', draftUrl, draftHead]);
  assert.deepEqual([world.releases.length, world.releases[0].task.github], [1, 'example/stock']);
});

test('a registered project gets no draft once its registration or a permission of its Git is gone', async () => {
  type Registered = Awaited<ReturnType<typeof registered>>;
  const withdrawals: Record<string, (world: Registered) => void> = {
    'no registration': ({ config }) => (config.registrations = {}),
    'another Git': ({ config }) => (config.registrations = { stock: 'https://github.com/example/other' }),
    'no access to the definition': ({ denied }) => denied.add(context),
    'no access to the code': ({ denied }) => denied.add(code),
    'no environment': ({ config }) => (config.environments = {}),
  };
  for (const [name, withdraw] of Object.entries(withdrawals)) {
    for (const [state, kind] of writes) {
      const world = await registered({ state, action_at: 0 });
      withdraw(world);
      await assert.rejects(world.act(world.task, { kind }), { code: 'scope' }, name);
      assert.equal(world.releases.length, 0, name);
      assert.deepEqual(await current(world), world.task, name);
    }
  }
});

test('without a way to look at the pull request, no draft is created', async () => {
  const world = createWorld();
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
  const world = createWorld();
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
  const world = createWorld();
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
  const world = createWorld();
  const task = await world.judged({ pr_first: true, state: 'publishing', action_at: 0 });
  world.outside.inspect = async () => ({ head: draftHead, status: 'merged', draft: false });
  const merged = await world.act(task, { kind: 'reconcile' });
  assert.deepEqual([merged.state, merged.pr_status, merged.pr_head], ['published', 'merged', draftHead]);
  assert.equal(world.memory.events.at(-1)?.kind, 'merged');
});

test('a person who is faster than the scheduler wins, and nothing is published', async () => {
  const world = createWorld();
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
  const world = createWorld();
  const ready = await world.judged({ pr_first: true });
  world.outside.settings = async () => {
    throw new Error('設定を読めません');
  };
  await assert.rejects(publishUnattended(world.deps, ready.id, signal), { code: 'external' });
  assert.deepEqual(await current(world), ready);
});
