import assert from 'node:assert/strict';
import test from 'node:test';

import type { Publisher } from '@sacty/contracts/backend';

import { requester, reviewer } from '../support.js';
import { attempt, createWorld, draftUrl, stock, version } from './support.js';

/** What the adapter reports. Only some of the codes rule out that a draft exists. */
function refusal(code: string): Error {
  return Object.assign(new Error('GitHub から確認できた内容'), { code });
}

test('the approved version is published as it is, after the intention is stored', async () => {
  const world = createWorld();
  const task = await world.judged({ state: 'approved' });
  world.outside.publish = async () => {
    const { task: stored } = await world.tasks.get(task.id);
    assert.equal(stored.state, 'publishing');
    assert.equal(stored.action_at, world.outside.time);
    return draftUrl;
  };
  const published = await world.act(task, { kind: 'publish' });
  assert.equal(published.state, 'published');
  assert.equal(published.published_url, draftUrl);
  assert.deepEqual(published.candidate, task.candidate);

  const [release] = world.releases;
  assert.equal(world.releases.length, 1);
  assert.equal(release.task.state, 'publishing');
  assert.deepEqual(release.version, version);
  assert.deepEqual(release.ruling, { record: task.decisions?.[0], withdrawals: 0, comparison: undefined });
  assert.equal(release.author, 'codex');
  assert.equal(release.publisher, undefined);
  await assert.rejects(world.act(task, { kind: 'publish' }), { code: 'conflict' });
  assert.equal(world.releases.length, 1);
});

test('a publication and its outcome belong to whoever asked for them, not to the one who approved', async () => {
  const world = createWorld();
  const approved = await world.act(await world.judged(), { kind: 'accept' });
  world.outside.publish = async () => {
    throw new Error('synthetic');
  };
  const lost = world.act(approved, { kind: 'publish' }, undefined, reviewer);
  await assert.rejects(lost, { code: 'external' });
  const { task: open } = await world.tasks.get(approved.id);
  world.outside.publish = async () => draftUrl;
  const published = await world.act(open, { kind: 'reconcile' });
  assert.deepEqual(
    published.acts?.map(({ revision, by }) => [revision, by.id]),
    [
      [2, requester.id],
      [3, reviewer.id],
      [4, reviewer.id],
      [5, requester.id],
      [6, requester.id],
    ],
  );
  assert.deepEqual(
    world.memory.events.slice(1).map(({ kind }) => kind),
    ['accept', 'publishing', 'publish_unconfirmed', 'publishing', 'published'],
  );
});

test('nothing is published without the original evidence or a current permission', async () => {
  const world = createWorld();
  const task = await world.judged({ state: 'approved' });
  const { contents } = world.memory;
  for (const name of ['pin', 'version/edit', 'checks/verify', 'decision/decide']) {
    const original = contents.get(`task/${name}`);
    assert.ok(original);
    contents.set(`task/${name}`, Buffer.from('{}'));
    await assert.rejects(world.act(task, { kind: 'publish' }), { code: 'snapshot' }, name);
    contents.set(`task/${name}`, original);
  }
  world.config.projects = { stock: { ...stock, branch: 'release' } };
  await assert.rejects(world.act(task, { kind: 'publish' }), { code: 'scope' });
  world.config.projects = { stock };
  await assert.rejects(world.act(task, { kind: 'publish' }, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(world.releases.length, 0);
  assert.deepEqual((await world.tasks.get(task.id)).task, task);
});

test('a definite refusal leaves the approval, so that the person can try again', async () => {
  const blocked = ['not_ready', 'target', 'publisher', 'collision', 'changed'];
  for (const code of [...blocked, 'base_moved', 'unwritten', 'refused']) {
    const world = createWorld();
    const task = await world.judged({ state: 'approved' });
    world.outside.publish = async () => {
      throw refusal(code);
    };
    await assert.rejects(world.act(task, { kind: 'publish' }), { code: 'external', message: /確認できた内容/ });
    const { task: held } = await world.tasks.get(task.id);
    assert.equal(held.state, 'approved', code);
    assert.deepEqual(held.problem, { code: 'publish', message: 'GitHub から確認できた内容' });

    world.outside.publish = async () => draftUrl;
    const published = await world.act(held, { kind: 'publish' });
    assert.equal(published.state, 'published');
    assert.equal(published.problem, undefined);
  }
});

test('an unknown outcome allows only a reconciliation and reveals no cause', async () => {
  const failures = [
    refusal('unavailable'),
    new Error('connect ECONNREFUSED 192.0.2.1:443'),
    new DOMException('timeout', 'TimeoutError'),
  ];
  for (const failure of failures) {
    const world = createWorld();
    const task = await world.judged({ state: 'approved' });
    world.outside.publish = async () => {
      throw failure;
    };
    await assert.rejects(world.act(task, { kind: 'publish' }), { code: 'external', message: /照合/ });
    const { task: open } = await world.tasks.get(task.id);
    assert.equal(open.state, 'publishing');
    assert.equal(open.problem?.code, 'publish_unconfirmed');
    assert.doesNotMatch(open.problem?.message ?? '', /192\.0\.2\.1|timeout/);
    for (const kind of ['publish', 'cancel'] as const) {
      await assert.rejects(world.act(open, { kind }), { code: 'action' });
    }

    // The outcome is known to be stored, so nobody has to wait.
    world.outside.publish = async () => draftUrl;
    const published = await world.act(open, { kind: 'reconcile' });
    assert.equal(published.state, 'published');
    assert.deepEqual(world.releases[1].version, world.releases[0].version);
  }
});

test('a failed reconciliation does not decide about an earlier call that may still be running', async () => {
  const minutes = 60_000;
  const cases = [
    // Without a look at GitHub, no time is long enough.
    ['unwritten', 60 * minutes, 'publishing'],
    ['refused', 10 * minutes - 1, 'publishing'],
    ['refused', 10 * minutes, 'approved'],
    // The earlier call may have checked the base before it moved.
    ['base_moved', 10 * minutes - 1, 'publishing'],
    ['base_moved', 10 * minutes, 'approved'],
    // This does not depend on who has written it.
    ['collision', 0, 'approved'],
    ['changed', 0, 'approved'],
    ['unavailable', 60 * minutes, 'publishing'],
  ] as const;
  for (const [code, elapsed, state] of cases) {
    const world = createWorld();
    const { time } = world.outside;
    const problem = { code: 'publish_unconfirmed', message: '' };
    const task = await world.judged({ state: 'publishing', action_at: time, problem });
    world.outside.time = time + elapsed;
    world.outside.publish = async () => {
      throw refusal(code);
    };
    await assert.rejects(world.act(task, { kind: 'reconcile' }), { code: 'external' });
    const { task: held } = await world.tasks.get(task.id);
    assert.equal(held.state, state, `${code} ${elapsed}`);
    assert.equal(held.problem?.code, state === 'approved' ? 'publish' : 'publish_unconfirmed');
    assert.deepEqual(held.candidate, task.candidate);
  }
});

test('only a call with an unknown outcome starts the wait again', async () => {
  const world = createWorld();
  const { time } = world.outside;
  const problem = { code: 'publish_unconfirmed', message: '' };
  let task = await world.judged({ state: 'publishing', action_at: time, problem });
  const steps = [
    [1, 'unavailable', 'publishing', 1],
    [5, 'base_moved', 'publishing', 1],
    [6, 'unwritten', 'publishing', 1],
    [10, 'refused', 'publishing', 1],
    [11, 'base_moved', 'approved', 11],
  ] as const;
  for (const [minute, code, state, waitingSince] of steps) {
    world.outside.time = time + minute * 60_000;
    world.outside.publish = async () => {
      throw refusal(code);
    };
    await assert.rejects(world.act(task, { kind: 'reconcile' }), { code: 'external' });
    ({ task } = await world.tasks.get(task.id));
    assert.equal(task.state, state, `${minute} ${code}`);
    assert.equal(task.action_at, time + waitingSince * 60_000, `${minute} ${code}`);
    // The advice to start over must not appear while a draft can still be created.
    if (state === 'publishing') assert.doesNotMatch(task.problem?.message ?? '', /確認できた内容/);
  }
});

test('a call that could not start leaves an earlier one open until the permission is restored', async () => {
  const world = createWorld();
  const problem = { code: 'publish_unconfirmed', message: '' };
  const task = await world.judged({ state: 'publishing', action_at: 0, problem });
  world.outside.publish = async () => {
    throw refusal('unwritten');
  };
  const advice = /前の公開の結果はまだ分かりません.*復旧してから照合.*-publish/;
  await assert.rejects(world.act(task, { kind: 'reconcile' }), { code: 'external', message: advice });
  const { task: open } = await world.tasks.get(task.id);
  assert.deepEqual([open.state, open.problem?.code], ['publishing', 'publish_unconfirmed']);
  assert.match(open.problem?.message ?? '', advice);

  world.outside.publish = async () => draftUrl;
  assert.equal((await world.act(open, { kind: 'reconcile' })).state, 'published');
});

test('an address that is missing from the reply is an unknown outcome', async () => {
  const world = createWorld();
  const task = await world.judged({ state: 'approved' });
  world.outside.publish = async () => '';
  await assert.rejects(world.act(task, { kind: 'publish' }), { code: 'external' });
  assert.equal((await world.tasks.get(task.id)).task.state, 'publishing');
});

test('a disconnected person does not lose the outcome', async () => {
  const world = createWorld();
  const task = await world.judged({ state: 'approved' });
  const connection = new AbortController();
  world.outside.publish = async (_, signal) => {
    connection.abort();
    signal?.throwIfAborted();
    return draftUrl;
  };
  await assert.rejects(world.act(task, { kind: 'publish' }, connection.signal), { code: 'external' });
  const { task: open } = await world.tasks.get(task.id);
  assert.equal(open.problem?.code, 'publish_unconfirmed');
});

test('a publication that may still run is only reconciled after its deadline', async () => {
  const world = createWorld();
  const { time } = world.outside;
  const task = await world.judged({ state: 'publishing', action_at: time });
  world.outside.time = time + 179_999;
  await assert.rejects(world.act(task, { kind: 'reconcile' }), { code: 'action', message: /3分後/ });
  assert.equal(world.releases.length, 0);

  world.outside.time = time + 180_000;
  const published = await world.act(task, { kind: 'reconcile' });
  assert.equal(published.state, 'published');
  assert.equal(world.releases[0].task.action_at, world.outside.time);
});

test('only one of two reconciliations reaches GitHub', async () => {
  const world = createWorld();
  const task = await world.judged({ state: 'publishing', action_at: 0 });
  const results = await Promise.allSettled([
    world.act(task, { kind: 'reconcile' }),
    world.act(task, { kind: 'reconcile' }),
  ]);
  assert.deepEqual(results.map(({ status }) => status).sort(), ['fulfilled', 'rejected']);
  assert.equal(world.releases.length, 1);
});

test('a stopped version is not reconciled either', async () => {
  const world = createWorld();
  const outputs = [{ ref: 'task@1', kind: 'trial', digest: 'd', title: '検証済み', withdrawn: true }] as const;
  const task = await world.judged({ state: 'publishing', action_at: 0, outputs: [...outputs] });
  await assert.rejects(world.act(task, { kind: 'reconcile' }), { code: 'sharing' });
  assert.equal(world.releases.length, 0);
});

test('a withdrawn permission keeps a publication open until the settings are restored', async () => {
  const world = createWorld();
  const task = await world.judged({ state: 'publishing', action_at: 0 });
  world.config.projects = {};
  await assert.rejects(world.act(task, { kind: 'reconcile' }), { code: 'scope' });
  assert.equal(world.releases.length, 0);
  assert.deepEqual((await world.tasks.get(task.id)).task, task);

  world.config.projects = { stock };
  assert.equal((await world.act(task, { kind: 'reconcile' })).state, 'published');
  assert.equal(world.releases.length, 1);
});

test('a source fetched by the runtime is published by the runtime', async () => {
  const world = createWorld();
  const base_image = { reference: 'worker', id: `sha256:${'a'.repeat(64)}` };
  const task = await world.judged({ state: 'approved', remote_source: true, base_image });
  await assert.rejects(world.act(task, { kind: 'publish' }), { code: 'external', message: /実行先/ });
  assert.deepEqual((await world.tasks.get(task.id)).task, task);

  const publisher: Publisher = async () => attempt.digest;
  const images: string[] = [];
  world.outside.publisher = ({ image }) => {
    images.push(image);
    return publisher;
  };
  await world.act(task, { kind: 'publish' });
  assert.equal(world.releases[0].publisher, publisher);
  // The login goes to the content that the task has fixed, not to what the tag names by now.
  assert.deepEqual(images, [base_image.id]);
});
