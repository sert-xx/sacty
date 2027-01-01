import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Version } from '@sacty/contracts/task';
import type { Delta } from '@sacty/contracts/worktree';
import type { GitRules } from '@sacty/domain/project';

import { acceptImplementation } from '../src/engine/implementation.js';
import type { Transition } from '../src/transitions.js';
import { createWorld, draftUrl, version, type World } from './decisions/support.js';
import { createTurn, file, reply, type Setup, stored, verifiedVersion } from './engine/author-support.js';

/** The same repository as that of the tasks below, under another name and spelling. */
const context = 'https://github.com/Example/stock.git';
const elsewhere = 'https://github.com/example/context.git';

const key = (url: string): string => url.toLowerCase().replace(/\.git$/, '');
const git: GitRules = {
  sameRepository: (a, b) => key(a) === key(b),
  onGitHub: (url) => key(url).replace('https://github.com/', ''),
  permission: () => 'granted',
  permitsDirectory: () => false,
  assignsCheckout: () => false,
};

/** Accepts the reply of an author while this URL is registered. */
async function implement(url: string, changes: Delta, setup: Setup = {}): Promise<Transition> {
  const { deps, turn } = createTurn({ ...setup, project: { github: 'example/stock' } });
  const config = { ...turn.settings.config, registrations: { context: url } };
  return acceptImplementation(deps, { ...turn, settings: { config, git, revision: 0 } }, reply(changes));
}

const code: Delta = { 'src/stock.mjs': file('second\n') };
const targets: Delta = { 'repositories.yaml': file('repositories: {}\n') };

test('an author cannot change the settings of a registered project together with the code', async () => {
  const transition = await implement(context, { ...code, ...targets });
  const { next } = transition;
  assert.equal(next.problem?.code, 'scope');
  assert.match(next.problem.message, /^repositories\.yaml は.*設定.*元の内容.*別に提案/);
  assert.deepEqual([next.after, next.candidate, stored(transition)], ['blocked', undefined, []]);

  // The same file is an ordinary one in a repository that nobody has registered.
  const accepted = await implement(elsewhere, { ...code, ...targets });
  assert.deepEqual(accepted.next.candidate?.paths, ['repositories.yaml', 'src/stock.mjs']);
});

test('a version from before the registration can be repaired by taking the settings back', async () => {
  const first = verifiedVersion({ 'src/stock.mjs': file('first\n'), ...targets });
  const task = {
    ...first.task,
    guidance: '設定は変えない',
    sent_back: [{ revision: 8, candidate_id: 'first', digest: first.content }],
  };
  const setup: Setup = { task, objects: first.objects };
  const repaired = await implement(context, { 'repositories.yaml': null }, setup);
  assert.equal(repaired.next.problem, undefined);
  assert.deepEqual(repaired.next.candidate?.paths, ['src/stock.mjs']);

  const kept = await implement(context, code, setup);
  assert.equal(kept.next.problem?.code, 'scope');
  assert.deepEqual(kept.next.candidate, first.task.candidate);
});

const mixed: Version = { ...version, delta: { ...version.delta, 'sacty.project.yaml': { data: 'MA==' } } };

function register(world: World, url: string): void {
  const config = { ...world.config, registrations: { context: url } };
  world.outside.settings = async () => ({ config, git, revision: 0 });
}

test('a version with settings is neither accepted nor published once its repository is registered', async () => {
  for (const [state, kind] of [
    ['ready', 'accept'],
    ['approved', 'publish'],
  ] as const) {
    const world = createWorld();
    const task = await world.judged({ state, action_at: 0 }, {}, mixed);
    register(world, context);
    const refusal = { code: 'scope', message: /^sacty\.project\.yaml は/ };
    await assert.rejects(world.act(task, { kind }), refusal, kind);
    assert.equal(world.releases.length, 0, kind);
    assert.deepEqual((await world.tasks.get(task.id)).task, task, kind);

    register(world, elsewhere);
    const { state: reached } = await world.act(task, { kind });
    assert.equal(reached, kind === 'accept' ? 'approved' : 'published', kind);
  }
});

/** What the adapter reports if there is no draft and none may be created. */
function reserved(): Error {
  return Object.assign(new Error('PR を作成しませんでした'), { code: 'settings' });
}

test('a draft from before the registration is still found, and no new one is created', async () => {
  const world = createWorld();
  const { time } = world.outside;
  const problem = { code: 'publish_unconfirmed', message: '' };
  const open = await world.judged({ state: 'publishing', action_at: time, problem }, {}, mixed);
  register(world, context);
  world.outside.publish = async () => {
    throw reserved();
  };
  // The interrupted call can still create the draft, so the answer is not final yet.
  world.outside.time = time + 60_000;
  await assert.rejects(world.act(open, { kind: 'reconcile' }), { code: 'external', message: /10 分以上/ });
  const { task: waiting } = await world.tasks.get(open.id);
  assert.deepEqual([waiting.state, waiting.action_at], ['publishing', time]);
  assert.deepEqual(world.releases[0].reserved, ['example/stock']);

  world.outside.publish = async () => draftUrl;
  const found = await world.act(waiting, { kind: 'reconcile' });
  assert.deepEqual([found.state, found.published_url], ['published', draftUrl]);
});

test('without a draft, the version returns to the person once the interrupted call has ended', async () => {
  const world = createWorld();
  const { time } = world.outside;
  const problem = { code: 'publish_unconfirmed', message: '' };
  const open = await world.judged({ state: 'publishing', action_at: time, problem }, {}, mixed);
  register(world, context);
  world.outside.time = time + 600_000;
  world.outside.publish = async () => {
    throw reserved();
  };
  await assert.rejects(world.act(open, { kind: 'reconcile' }), { code: 'external' });
  const { task: held } = await world.tasks.get(open.id);
  assert.deepEqual(
    [held.state, held.problem],
    ['approved', { code: 'publish', message: 'PR を作成しませんでした' }],
  );

  // From here on, the settings alone refuse it, without another look at GitHub.
  await assert.rejects(world.act(held, { kind: 'publish' }), { code: 'scope' });
  assert.equal(world.releases.length, 1);
  assert.equal((await world.act(held, { kind: 'cancel' })).state, 'canceled');
});

test('a name that only GitHub can compare is handed over, but not for other work', async () => {
  const world = createWorld();
  register(world, elsewhere);
  const task = await world.judged({ state: 'approved' }, {}, mixed);
  world.outside.publish = async () => {
    throw reserved();
  };
  await assert.rejects(world.act(task, { kind: 'publish' }), { code: 'external' });
  assert.deepEqual(world.releases[0].reserved, ['example/context']);
  assert.equal((await world.tasks.get(task.id)).task.state, 'approved');

  const plain = createWorld();
  register(plain, elsewhere);
  await plain.act(await plain.judged({ state: 'approved' }), { kind: 'publish' });
  assert.equal(plain.releases[0].reserved, undefined);
});

test('other work on a registered repository goes on', async () => {
  const world = createWorld();
  register(world, context);
  const task = await world.judged();
  const approved = await world.act(task, { kind: 'accept' });
  assert.equal((await world.act(approved, { kind: 'publish' })).state, 'published');
  assert.deepEqual(world.releases[0].version, version);
});
