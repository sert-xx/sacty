import assert from 'node:assert/strict';
import test from 'node:test';

import type { Config } from '@sacty/contracts/config';
import type { Input, Task } from '@sacty/contracts/task';
import { actions, publishesItself } from '@sacty/domain/task';

import { createDecisions } from '../../src/decisions.js';
import type { GitHub, Release } from '../../src/ports.js';
import { newTask, requester } from '../support.js';
import { createWorld, draftHead, draftUrl, stock, version, type World } from './support.js';

type Find = NonNullable<GitHub['findPullRequest']>;

const updatedHead = 'e'.repeat(40);
const problem = { code: 'publish_unconfirmed', message: '' };
/** The runtime has fetched the source, and no publisher is available in these tests. */
const fetched: Partial<Task> = {
  remote_source: true,
  base_image: { reference: 'worker', id: `sha256:${'a'.repeat(64)}` },
};
const published: Partial<Task> = {
  ...fetched,
  pr_first: true,
  state: 'published',
  action_at: 0,
  published_url: draftUrl,
  pr_head: draftHead,
  pr_status: 'open',
};
/** Nobody knows whether the draft exists. */
const interrupted: Partial<Task> = {
  ...fetched,
  pr_first: true,
  state: 'publishing',
  action_at: 0,
  problem,
};

const stoppedTrial = [
  { ref: 'task@1', kind: 'trial', digest: 'd', title: '検証済み', withdrawn: true },
] as const;
const basedOnOrigin: Input = { ...newTask().input, from: ['origin@1'] };

/** What an operator can change so that nothing may be published, while the source stays permitted. */
const withdrawals: Record<string, (world: World) => void> = {
  'the image': ({ config, pinned }) => (config.backends = { local: { ...pinned.backend, image: 'other' } }),
  'the backend': ({ config }) => (config.backends = {}),
  'the checks': ({ config }) => (config.projects = { stock: { ...stock, checks: [['npm', 'run', 'check']] } }),
};

/** The project is gone, or its name stands for another branch, another repository or none. */
const otherSources: Config['projects'][] = [
  {},
  { stock: { ...stock, branch: 'release' } },
  { stock: { ...stock, github: 'example/stock-tools' } },
  { stock: { ...stock, github: undefined } },
];

async function current({ tasks }: World): Promise<Task> {
  return (await tasks.get('task')).task;
}

function reconcile(world: World, { id, revision }: Task, findPullRequest: Find): Promise<Task> {
  const github: GitHub = { ...world.deps.github, findPullRequest };
  return createDecisions({ ...world.deps, github }).act(id, { kind: 'reconcile', revision }, requester);
}

const unused: Find = async () => assert.fail('ここでは PR を探しません');

test('a merge is noted although the settings no longer permit to run or publish anything', async () => {
  for (const [name, withdraw] of Object.entries(withdrawals)) {
    const world = createWorld();
    const task = await world.judged(published);
    withdraw(world);
    world.outside.inspect = async (release) => {
      assert.deepEqual(release.version, version, name);
      // The commit names the author, so without it every commit would look changed.
      assert.deepEqual([release.author, release.publisher], ['codex', undefined], name);
      return { head: draftHead, status: 'merged', draft: false };
    };
    const seen = await world.act(task, { kind: 'reconcile' });
    assert.deepEqual([seen.state, seen.pr_status, seen.pr_head], ['published', 'merged', draftHead], name);
    assert.equal(world.memory.events.at(-1)?.kind, 'merged', name);
    assert.equal(world.releases.length, 0, name);
  }
});

test('a look still needs the source and the evidence of the version', async () => {
  const world = createWorld();
  const task = await world.judged(published);
  world.outside.inspect = async () => assert.fail('確認の前に照合しません');
  for (const projects of otherSources) {
    world.config.projects = projects;
    await assert.rejects(world.act(task, { kind: 'reconcile' }), { code: 'scope' });
  }
  world.config.projects = { stock };
  const { contents } = world.memory;
  for (const name of ['pin', 'version/edit', 'checks/verify', 'decision/decide']) {
    const original = contents.get(`task/${name}`);
    assert.ok(original);
    contents.set(`task/${name}`, Buffer.from('{}'));
    await assert.rejects(world.act(task, { kind: 'reconcile' }), { code: 'snapshot' }, name);
    contents.set(`task/${name}`, original);
  }
  assert.deepEqual(await current(world), task);
});

/** What a person can stop after the publication. */
const stops: Record<string, (world: World) => Promise<Task>> = {
  'the version': (world) => world.judged({ ...published, outputs: [...stoppedTrial] }),
  'a source': async (world) => {
    await world.origin();
    const task = await world.judged({ ...published, input: basedOnOrigin });
    await world.share('origin@1', 'stop');
    return task;
  },
};

test('a stop by a person does not hide what has become of the pull request', async () => {
  const outcomes = [
    [draftHead, 'merged', 'merged', /承認として記録しました.*停止中のまま/],
    [draftHead, 'closed', 'closed', /マージされずに閉じられています/],
    // Neither a stop nor a merge makes another commit the published one.
    [updatedHead, 'merged', 'changed', /発行した版の承認に数えません/],
  ] as const;
  for (const [name, stop] of Object.entries(stops)) {
    for (const [head, status, expected, detail] of outcomes) {
      const label = `${name} ${expected}`;
      const world = createWorld();
      const task = await stop(world);
      world.outside.inspect = async (release, url) => {
        assert.deepEqual([release.version, release.task.pr_head, url], [version, draftHead, draftUrl], label);
        return { head, status, draft: false };
      };
      const seen = await world.act(task, { kind: 'reconcile' });
      assert.deepEqual([seen.state, seen.pr_status, seen.pr_head], ['published', expected, draftHead], label);
      // The stop stays, and nothing is written to GitHub.
      assert.deepEqual([seen.outputs, world.releases.length], [task.outputs, 0], label);
      assert.match(world.memory.events.at(-1)?.detail ?? '', detail, label);
    }
  }
});

test('nobody is led to the merge of a stopped version that is open again', async () => {
  for (const [name, stop] of Object.entries(stops)) {
    const world = createWorld();
    await stop(world);
    const stored = await world.tasks.get('task');
    const closed: Task = { ...structuredClone(stored.task), pr_status: 'closed' };
    const { task } = await world.tasks.save(stored, closed, { event: { kind: 'test', detail: '' } });
    const seen = await world.act(task, { kind: 'reconcile' });
    const { detail } = world.memory.events.at(-1) ?? assert.fail(name);
    assert.equal(seen.pr_status, 'open', name);
    assert.match(detail, /停止中のため、マージしないでください/, name);
    assert.doesNotMatch(detail, /マージを待っています/, name);
  }
});

test('a look at a stopped version still needs the permission and every original', async () => {
  const own = ['task/pin', 'task/version/edit', 'task/checks/verify', 'task/decision/decide'];
  const cases = {
    'the version': own,
    'a source': [...own, 'origin/pin', 'origin/artifact/origin@1'],
  };
  for (const [name, originals] of Object.entries(cases)) {
    const world = createWorld();
    const task = await stops[name](world);
    world.outside.inspect = async () => assert.fail('確認の前に照合しません');
    for (const projects of otherSources) {
      world.config.projects = projects;
      await assert.rejects(world.act(task, { kind: 'reconcile' }), { code: 'scope' }, name);
    }
    world.config.projects = { stock };
    const { contents } = world.memory;
    for (const key of originals) {
      const original = contents.get(key);
      assert.ok(original, key);
      contents.set(key, Buffer.from('{}'));
      await assert.rejects(world.act(task, { kind: 'reconcile' }), { code: 'snapshot' }, `${name} ${key}`);
      contents.set(key, original);
    }
    assert.deepEqual(await current(world), task, name);
  }

  // What the operator no longer permits is no stop of a person.
  const world = createWorld();
  const task = await stops['a source'](world);
  world.outside.inspect = async () => assert.fail('確認の前に照合しません');
  world.config.projects = { stock: { ...stock, contexts: ['another'] } };
  await assert.rejects(world.act(task, { kind: 'reconcile' }), { code: 'sharing' });
});

test('a stop permits no revision and no other publication, also while a look goes on', async () => {
  for (const [name, code] of [
    ['the version', 'action'],
    ['a source', 'sharing'],
  ] as const) {
    const world = createWorld();
    const task = await stops[name](world);
    world.outside.inspect = async () => assert.fail('修正のためには照合しません');
    await assert.rejects(world.act(task, { kind: 'revise', note: '単位も表示する' }), { code }, name);
    for (const kind of ['publish', 'accept'] as const) {
      await assert.rejects(world.act(task, { kind }), { code: 'action' }, `${name} ${kind}`);
    }
    assert.deepEqual([await current(world), world.releases.length], [task, 0], name);
  }
});

test('a revision needs the whole permission, although a look does not', async () => {
  for (const [name, withdraw] of Object.entries(withdrawals)) {
    const world = createWorld();
    const task = await world.judged(published);
    withdraw(world);
    await assert.rejects(world.act(task, { kind: 'revise', note: '単位も表示する' }), { code: 'scope' }, name);
    assert.deepEqual(await current(world), task, name);
  }
});

test('after a withdrawal, an unknown outcome is looked up and nothing is published', async () => {
  for (const [name, withdraw] of Object.entries(withdrawals)) {
    const world = createWorld();
    const task = await world.judged(interrupted);
    withdraw(world);
    world.outside.inspect = async () => ({ head: draftHead, status: 'merged', draft: false });
    const asked: Release[] = [];
    const found = await reconcile(world, task, async (release) => {
      asked.push(release);
      return draftUrl;
    });
    assert.deepEqual([found.state, found.problem], ['published', undefined], name);
    assert.deepEqual([found.published_url, found.pr_head], [draftUrl, draftHead], name);
    assert.equal(found.pr_status, 'merged', name);
    const [release] = asked;
    assert.deepEqual([asked.length, release.task.state, release.publisher], [1, 'publishing', undefined], name);
    assert.deepEqual(release.version, version, name);
    assert.equal(world.releases.length, 0, name);
  }
});

test('a draft that is not found is only ruled out once the earlier call has ended', async () => {
  const world = createWorld();
  const { time } = world.outside;
  const task = await world.judged({ ...interrupted, action_at: time });
  world.config.backends = {};
  const missing: Find = async () => undefined;

  world.outside.time = time + 599_999;
  await assert.rejects(reconcile(world, task, missing), { code: 'external', message: /10 分以上/ });
  const open = await current(world);
  assert.deepEqual([open.state, open.problem?.code], ['publishing', 'publish_unconfirmed']);
  assert.equal(open.action_at, time, 'a look does not start the wait again');

  world.outside.time = time + 600_000;
  const message = /照合だけを行い、何も書き込んでいません/;
  await assert.rejects(reconcile(world, open, missing), { code: 'external', message });
  const held = await current(world);
  assert.deepEqual([held.state, held.problem?.code], ['ready', 'publish']);
  assert.match(held.problem?.message ?? '', message);
  assert.deepEqual([held.candidate, held.published_url], [task.candidate, undefined]);

  // Neither the scheduler nor a person gets around the withdrawal, and nobody can approve it here.
  assert.deepEqual([publishesItself(held), actions(held).includes('accept')], [false, false]);
  await assert.rejects(world.act(held, { kind: 'publish' }), { code: 'scope', message: /許可されていません/ });
  assert.equal(world.releases.length, 0);
});

test('a look without a clear answer leaves the outcome open', async () => {
  const cases = [
    ['unwritten', 'publishing'],
    ['unavailable', 'publishing'],
    // There is a pull request, but with something else.
    ['changed', 'ready'],
  ] as const;
  for (const [code, state] of cases) {
    const world = createWorld();
    const task = await world.judged(interrupted);
    world.config.backends = {};
    const looking = reconcile(world, task, async () => {
      throw Object.assign(new Error('GitHub から確認できた内容'), { code });
    });
    await assert.rejects(looking, { code: 'external' }, code);
    const left = await current(world);
    assert.deepEqual([left.state, left.published_url], [state, undefined], code);
    assert.equal(world.releases.length, 0, code);
  }
});

test('a lost revision is only found in the pull request of the task', async () => {
  const world = createWorld();
  const revised = { ...interrupted, published_url: draftUrl, pr_previous: draftHead };
  const task = await world.judged(revised);
  world.config.backends = {};
  world.outside.inspect = async () => ({ head: updatedHead, status: 'open', draft: true });
  const elsewhere = reconcile(world, task, async () => 'https://github.com/example/stock/pull/2');
  await assert.rejects(elsewhere, { code: 'external' });
  const open = await current(world);
  assert.deepEqual([open.state, open.published_url], ['publishing', draftUrl]);

  const found = await reconcile(world, open, async () => draftUrl);
  assert.deepEqual([found.state, found.pr_status, found.published_url], ['published', 'open', draftUrl]);
  assert.deepEqual([found.pr_previous, found.pr_head], [draftHead, updatedHead]);
  assert.equal(world.releases.length, 0);
});

test('an interrupted publication is not looked up without its source, its evidence or its end', async () => {
  for (const projects of otherSources) {
    const world = createWorld();
    const task = await world.judged(interrupted);
    world.config.projects = projects;
    await assert.rejects(reconcile(world, task, unused), { code: 'scope' });
    assert.deepEqual(await current(world), task);
  }

  // Nobody knows whether a stopped version is published, so neither a look nor a repetition may find out.
  for (const backends of [undefined, {}]) {
    const world = createWorld();
    await world.origin();
    const task = await world.judged({ ...interrupted, input: basedOnOrigin });
    await world.share('origin@1', 'stop');
    if (backends !== undefined) world.config.backends = backends;
    await assert.rejects(reconcile(world, task, unused), { code: 'sharing' });
    assert.deepEqual([await current(world), world.releases.length], [task, 0]);
  }

  const { time } = createWorld().outside;
  const cases: [Partial<Task>, string][] = [
    [{ outputs: [...stoppedTrial] }, 'sharing'],
    // Without a stored outcome, the call may still be running.
    [{ action_at: time, problem: undefined }, 'action'],
    // Where a person approves here, nothing follows a merge. So this stays as it was.
    [{ pr_first: undefined }, 'scope'],
  ];
  for (const [changes, code] of cases) {
    const world = createWorld();
    const task = await world.judged({ ...interrupted, ...changes });
    world.config.backends = {};
    await assert.rejects(reconcile(world, task, unused), { code }, code);
    assert.deepEqual(await current(world), task, code);
    assert.equal(world.releases.length, 0, code);
  }
});

test('while the permission stands, a reconciliation publishes as before', async () => {
  const world = createWorld();
  const task = await world.judged({ ...interrupted, remote_source: undefined });
  const done = await reconcile(world, task, unused);
  assert.deepEqual([done.state, done.published_url, world.releases.length], ['published', draftUrl, 1]);
});
