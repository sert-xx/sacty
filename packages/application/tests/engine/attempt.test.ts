import assert from 'node:assert/strict';
import test from 'node:test';

import type { Source, Spec, Status } from '@sacty/contracts/job';
import type { Assignment, Attempt, Pinned, Task } from '@sacty/contracts/task';
import { createFile } from '@sacty/domain/worktree';

import { advance } from '../../src/engine/attempt.js';
import { reserve } from '../../src/engine/reserve.js';
import type { EngineDependencies } from '../../src/engine/turn.js';
import type { NewTask } from '../../src/tasks.js';
import { pack, packed, plainPack } from '../pack-support.js';
import {
  createExecution,
  failed,
  files,
  manifestDigest,
  pinned,
  shared,
  space,
  transitionOf,
} from './execution-support.js';

type Phase = Status['phase'];

const instance = space.spec.instance;
const unsent: Partial<Attempt> = { confirmed: false, dispatched: false };

/** A task whose shared environment is ready for its attempts. */
function loaded(active: Attempt, changes: Partial<NewTask> = {}): Partial<NewTask> {
  return { workspace: space, manifest_digest: manifestDigest, active, ...changes };
}

/** A task whose environment exists but has no files yet. */
function unloaded(changes: Partial<NewTask> = {}): Partial<NewTask> {
  const active = shared('a', unsent, { instance: undefined });
  const spec = { ...space.spec, instance: undefined };
  return { workspace: { ...space, spec, loaded: false }, active, ...changes };
}

function report(phase: Phase, changes: Partial<Status> = {}): (spec: Spec) => Promise<Status> {
  return async ({ id }) => ({ id, phase, instance, ...changes });
}

test('an interruption before any save neither repeats the work nor loses it', async () => {
  const world = createExecution();
  world.outside.exists = false;
  let stored = await world.keep({ state: 'queued' });
  stored = await world.save(stored, transitionOf(reserve(world.deps, world.turn(stored.task))));

  const kinds: string[] = [];
  for (;;) {
    // The first process ends before it can save. The next one only knows the stored attempt.
    await advance(world.deps, world.turn(stored.task));
    const outcome = await advance(world.deps, world.turn(stored.task));
    if (outcome === 'waiting') break;
    const transition = transitionOf(outcome);
    kinds.push(transition.change.event.kind);
    stored = await world.save(stored, transition);
  }
  assert.deepEqual(kinds, ['prepared', 'workspace', 'dispatch', 'running']);
  assert.deepEqual(world.calls, ['ensure', 'ensure', 'load', 'load', 'start']);
  const { active, runs, traffic, workspace } = stored.task;
  assert.deepEqual([active?.dispatched, active?.confirmed, runs, traffic.loads], [true, true, 1, 1]);
  assert.equal(workspace?.loaded, true);
  assert.deepEqual([workspace?.spec.instance, active?.spec.instance], [instance, instance]);

  world.outside.inspect = report('finished', { result: failed });
  const collected = await advance(world.deps, world.turn(stored.task));
  assert.deepEqual(collected, { result: failed });
  // Adopting the result and its usage is left to the caller.
  assert.equal(stored.task.usage.input_tokens, 0);
});

test('a prepared environment is not called isolated, because its network can be open', async () => {
  const world = createExecution();
  world.outside.exists = false;
  let stored = await world.keep({ state: 'queued' });
  stored = await world.save(stored, transitionOf(reserve(world.deps, world.turn(stored.task))));
  const { change } = transitionOf(await advance(world.deps, world.turn(stored.task)));
  assert.equal(change.event.kind, 'prepared');
  // Only the record of a passed verification says what the settings tell about the network.
  assert.doesNotMatch(change.event.detail, /隔離|通信|ネットワーク/);
});

test('a request is recorded before it is sent, and sent again unchanged', async () => {
  const world = createExecution();
  let stored = await world.keep(loaded(shared('a', unsent)));
  const intent = transitionOf(await advance(world.deps, world.turn(stored.task)));
  assert.equal(intent.change.event.kind, 'dispatch');
  assert.deepEqual(world.requests, []);
  stored = await world.save(stored, intent);

  // The environment accepts the request, but its answer is lost before anyone can see that it runs.
  world.outside.answer = async () => {
    throw new Error('connection reset');
  };
  const { inspect } = world.outside;
  world.outside.inspect = report('ready');
  const lost = transitionOf(await advance(world.deps, world.turn(stored.task)));
  assert.deepEqual([lost.change.event.kind, lost.next.active?.confirmed], ['reconnecting', false]);
  stored = await world.save(stored, lost);

  world.outside.answer = async () => {};
  const again = transitionOf(await advance(world.deps, world.turn(stored.task)));
  assert.equal(again.change.event.kind, 'started');
  assert.deepEqual(world.requests[1], world.requests[0]);
  assert.deepEqual(world.calls, ['start']);

  world.outside.inspect = inspect;
  const found = transitionOf(await advance(world.deps, world.turn(stored.task)));
  assert.equal(found.change.event.kind, 'running');
  assert.deepEqual([found.next.active?.confirmed, found.next.active?.faults], [true, undefined]);
});

test('work that may have started is never started again', async () => {
  const cases: [Phase, Partial<Attempt>][] = [
    ['missing', {}],
    ['lost', {}],
    ['ready', {}],
    ['missing', { confirmed: false }],
    ['missing', unsent],
  ];
  for (const [phase, changes] of cases) {
    const world = createExecution();
    world.outside.inspect = report(phase);
    const { task } = await world.keep(loaded(shared('a', changes)));
    const { next } = transitionOf(await advance(world.deps, world.turn(task)));
    assert.deepEqual([next.state, next.after, next.problem?.code], ['cleaning', 'blocked', 'lost'], phase);
    assert.deepEqual(world.calls, [], phase);
  }
});

test('an observed lack of memory is shown without calling it the cause', async () => {
  const world = createExecution();
  world.outside.inspect = report('lost', { observed_reason: 'oom' });
  const { task } = await world.keep(loaded(shared('a')));
  const { next } = transitionOf(await advance(world.deps, world.turn(task)));
  assert.match(next.problem?.message ?? '', /メモリ不足を観測しました。ほかの原因も考えられます。.*2048 MiB/);
});

test('a result that arrives after the deadline is not collected', async () => {
  const world = createExecution();
  const { task } = await world.keep(loaded(shared('a')));
  world.outside.inspect = async (spec) => {
    world.outside.now = 121_000;
    return report('finished', { result: failed })(spec);
  };
  const late = transitionOf(await advance(world.deps, world.turn(task)));
  assert.deepEqual([late.next.after, late.next.problem?.code], ['blocked', 'deadline']);

  world.outside.inspect = async () => assert.fail('nothing is left to ask');
  const over = transitionOf(await advance(world.deps, world.turn(task)));
  assert.equal(over.next.problem?.code, 'deadline');
});

test('an answer that cannot belong to the attempt is refused at once', async () => {
  const answers: Record<string, [Partial<Attempt>, (spec: Spec) => Promise<Status>]> = {
    'running without a request': [unsent, report('running')],
    'finished without a request': [unsent, report('finished', { result: failed })],
    'another environment': [{}, report('finished', { result: failed, instance: 'container-2' })],
    'an unknown environment': [{}, report('running', { instance: undefined })],
    'another attempt': [{}, async () => ({ id: 'b'.repeat(32), phase: 'running', instance })],
    'no result': [{}, report('finished')],
  };
  for (const [name, [changes, answer]] of Object.entries(answers)) {
    const world = createExecution();
    world.outside.inspect = answer;
    const { task } = await world.keep(loaded(shared('a', changes)));
    const { next } = transitionOf(await advance(world.deps, world.turn(task)));
    assert.deepEqual([next.state, next.problem?.code], ['cleaning', 'backend'], name);
    assert.deepEqual(world.calls, [], name);
  }
});

test('an unreachable backend is asked three more times with growing pauses', async () => {
  const world = createExecution();
  world.outside.inspect = async () => {
    throw new Error('connect ECONNREFUSED 192.0.2.1:2375');
  };
  let { task }: { task: Task } = await world.keep(loaded(shared('a')));
  const pauses: number[] = [];
  for (let contact = 1; contact <= 3; contact++) {
    const { next, change } = transitionOf(await advance(world.deps, world.turn(task)));
    assert.equal(change.event.kind, 'reconnecting');
    pauses.push((next.active?.not_before ?? 0) - world.outside.now);
    task = next;
  }
  assert.deepEqual(pauses, [1_000, 2_000, 4_000]);

  const { next } = transitionOf(await advance(world.deps, world.turn(task)));
  assert.deepEqual([next.state, next.after, next.problem?.code], ['cleaning', 'blocked', 'backend']);
  assert.match(next.problem?.message ?? '', /送信済み/);
  assert.doesNotMatch(next.problem?.message ?? '', /192\.0\.2\.1/);
});

test('a cause that the backend states is shown and not tried again', async () => {
  const world = createExecution();
  world.outside.inspect = async () => {
    throw Object.assign(new Error('実行イメージを取得できません'), { code: 'image' });
  };
  const { task } = await world.keep(loaded(shared('a')));
  const { next } = transitionOf(await advance(world.deps, world.turn(task)));
  assert.equal(next.problem?.code, 'backend');
  assert.match(next.problem?.message ?? '', /^実行イメージを取得できません。/);
});

test('an interruption by the caller is not a failure of the backend', async () => {
  const world = createExecution();
  const controller = new AbortController();
  world.outside.inspect = async () => {
    controller.abort();
    throw new Error('closed');
  };
  const { task } = await world.keep(loaded(shared('a')));
  await assert.rejects(advance(world.deps, world.turn(task), controller.signal), { name: 'AbortError' });
});

test('the first load names the environment that was just observed', async () => {
  const world = createExecution();
  const { task } = await world.keep(unloaded());
  assert.equal(task.active?.spec.instance, undefined);
  const { next, change } = transitionOf(await advance(world.deps, world.turn(task)));
  assert.deepEqual([change.event.kind, next.problem], ['workspace', undefined]);
  assert.deepEqual(world.calls, ['load']);
});

test('every attempt that shares a loaded environment is bound to it', async () => {
  const world = createExecution();
  const peer = shared('b', unsent, { instance: undefined });
  const { task } = await world.keep(unloaded({ peers: [peer] }));
  const { next, change } = transitionOf(await advance(world.deps, world.turn(task)));
  assert.equal(next.manifest_digest, manifestDigest);
  assert.equal(next.peers?.[0].spec.instance, instance);
  assert.deepEqual([next.traffic.files, next.traffic.source_bytes], [1, 23]);
  // The controller already has these files.
  assert.deepEqual(change.objects, []);
});

test('a fetched base is described once and has to stay the same', async () => {
  const remote: Pinned = {
    ...pinned,
    project: { ...pinned.project, source: 'github', path: '', github: 'example/stock' },
  };
  const world = createExecution(remote);
  let stored = await world.keep(unloaded({ remote_source: true, github: 'example/stock' }));
  const first = transitionOf(await advance(world.deps, world.turn(stored.task)));
  assert.deepEqual(
    first.change.objects?.map(({ name }) => name),
    ['manifest'],
  );
  assert.equal(first.next.excluded, 3);
  stored = await world.save(stored, first);

  // The next environment starts empty again.
  const renewed: Task = { ...stored.task, ...unloaded() };
  const second = transitionOf(await advance(world.deps, world.turn(renewed)));
  assert.deepEqual(second.change.objects, []);

  world.outside.files = { ...files, 'src/other.mjs': createFile(Buffer.from('changed\n')) };
  await assert.rejects(advance(world.deps, world.turn(renewed)), { code: 'snapshot' });
});

test('packed skills are loaded with the base, and every environment has to give the same', async () => {
  const { name, material } = packed(pack);
  const world = createExecution({ ...pinned, context: { review: material } }, { [name]: pack });
  const stored = await world.keep(unloaded());
  const first = transitionOf(await advance(world.deps, world.turn(stored.task)));
  assert.deepEqual([first.change.event.kind, first.next.problem], ['workspace', undefined]);
  assert.deepEqual(world.sources[0].pack, pack);
  // The skills are no files of the project.
  assert.equal(first.next.traffic.files, 1);
  assert.notEqual(first.next.manifest_digest, manifestDigest);

  const loadedOnce = await world.save(stored, first);
  const renewed: Task = { ...loadedOnce.task, ...unloaded() };
  const second = transitionOf(await advance(world.deps, world.turn(renewed)));
  assert.equal(second.next.manifest_digest, first.next.manifest_digest);
});

test('a relay that refuses, loses or alters packed skills stops the task before any work', async () => {
  const { name, material } = packed(pack);
  const relays: Record<string, (source: Source) => Source> = {
    refused: () => {
      throw Object.assign(new Error('実行先の応答が契約に一致しません'), { code: 'invalid' });
    },
    lost: (source) => ({ ...source, pack: undefined }),
    altered: (source) => ({ ...source, pack: plainPack }),
  };
  for (const [change, relay] of Object.entries(relays)) {
    const world = createExecution({ ...pinned, context: { review: material } }, { [name]: pack });
    world.outside.relay = relay;
    const { task } = await world.keep(unloaded());
    const { next } = transitionOf(await advance(world.deps, world.turn(task)));
    assert.deepEqual([next.state, next.after, next.problem?.code], ['cleaning', 'blocked', 'backend'], change);
    assert.match(next.problem?.message ?? '', /Runtime と Manager を制御側と同じ版に/, change);
    assert.deepEqual(world.calls, ['load'], change);
  }
});

test('code and skills that are too large together are not called a difference of versions', async () => {
  const { name, material } = packed(pack);
  const world = createExecution({ ...pinned, context: { review: material } }, { [name]: pack });
  world.outside.relay = () => {
    const fields = { code: 'invalid', oversized: true };
    throw Object.assign(new Error('依頼データが転送上限を超えています'), fields);
  };
  const { task } = await world.keep(unloaded());
  const { next } = transitionOf(await advance(world.deps, world.turn(task)));
  assert.deepEqual([next.state, next.after, next.problem?.code], ['cleaning', 'blocked', 'backend']);
  const message = next.problem?.message ?? '';
  assert.match(message, /^依頼データが転送上限を超えています。.*約 48 MiB/);
  assert.match(message, /source_paths.*補助ファイル.*新しく依頼/);
  assert.doesNotMatch(message, /同じ版|Manager/);
  assert.deepEqual(world.calls, ['load']);
});

test('the choice of an environment receives no packed skills', async () => {
  const { name, material } = packed(pack);
  const world = createExecution({ ...pinned, context: { review: material } }, { [name]: pack });
  const { task } = await world.keep(unloaded({ stage: 'choose', candidate: undefined }));
  const { change } = transitionOf(await advance(world.deps, world.turn(task)));
  assert.equal(change.event.kind, 'selection_workspace');
  assert.deepEqual(world.sources, [{ commit: task.base, files: {} }]);
});

test('a source other than the accepted one is never loaded', async () => {
  const world = createExecution();
  const { task } = await world.keep(unloaded({ remote_source: true, github: 'example/stock' }));
  await assert.rejects(advance(world.deps, world.turn(task)), { code: 'snapshot' });
  assert.deepEqual(world.calls, []);
});

test('a backend that cannot share an environment stops the task', async () => {
  const world = createExecution();
  const { open, publisher } = world.deps.execution;
  const deps: EngineDependencies = {
    ...world.deps,
    execution: { publisher, open: async (config) => ({ ...(await open(config)), load: undefined }) },
  };
  const { task } = await world.keep(unloaded());
  const { next } = transitionOf(await advance(deps, world.turn(task)));
  assert.deepEqual([next.state, next.after, next.problem?.code], ['cleaning', 'blocked', 'backend']);
  assert.deepEqual(world.calls, []);
});

test('an early observer without a credential only spares the verification if nothing was sent', async () => {
  const role: Assignment = { agent: { provider: 'codex' }, auth: { mode: 'subscription' } };
  const peers = [shared('a')];
  for (const dispatched of [false, true]) {
    // Reading a secret always fails in these tests.
    const world = createExecution({ ...pinned, roles: { observe: role } });
    const early: Partial<Attempt> = { ...unsent, dispatched, lens: 'scope', verify_id: peers[0].spec.id };
    const { task } = await world.keep(loaded(shared('b', early, { stage: 'observe' }), { peers }));
    const { next } = transitionOf(await advance(world.deps, world.turn(task)));
    assert.deepEqual(world.requests, []);
    assert.deepEqual([next.state, next.after], ['cleaning', dispatched ? 'blocked' : 'queued']);
    // The answer to a request can be lost, so that observer may still arrive in the environment.
    const { problem, deferred_problem: deferred, workspace } = next;
    const expected = dispatched ? ['auth', undefined, true] : [undefined, 'auth', undefined];
    assert.deepEqual([problem?.code, deferred?.code, workspace?.retire], expected);
  }
});

/** An author whose request waits to be sent, with the records of a new task. */
async function authoring(changes: Partial<Attempt> = {}) {
  const role: Assignment = { agent: { provider: 'codex' }, auth: { mode: 'subscription' } };
  const world = createExecution({ ...pinned, roles: { implement: role, decide: role } });
  world.outside.inspect = report('ready');
  const own: Partial<Attempt> = { confirmed: false, agent: { provider: 'codex', auth: 'subscription' } };
  const active = shared('a', { ...own, ...changes }, { stage: 'implement' });
  const task: Partial<NewTask> = {
    stage: 'implement',
    candidate: undefined,
    agent_names: { implement: 'lead', decide: 'lead' },
    attempts: [],
  };
  const login = async (): Promise<string> => JSON.stringify({ tokens: { access_token: 'synthetic' } });
  const deps: EngineDependencies = {
    ...world.deps,
    secrets: { ...world.deps.secrets, subscription: login },
  };
  return { world, deps, stored: await world.keep(loaded(active, task)) };
}

test('an older side that refuses the details of the usage gets the same attempt without them', async () => {
  // A shared environment refuses them at once. A separate one only reports that nothing has started.
  const cases: [string, [string, true | undefined][]][] = [
    ['invalid', [['usage_totals', true]]],
    [
      'unavailable',
      [
        ['reconnecting', undefined],
        ['reconnecting', true],
      ],
    ],
  ];
  for (const [code, expected] of cases) {
    const setup = await authoring();
    const { world, deps } = setup;
    let { stored } = setup;
    world.outside.answer = async () => {
      if (world.requests.at(-1)?.usage_details !== true) return;
      throw Object.assign(new Error('実行先の応答が契約に一致しません'), { code });
    };
    for (const [kind, totals] of expected) {
      const refused = transitionOf(await advance(deps, world.turn(stored.task)));
      assert.deepEqual([refused.change.event.kind, refused.next.active?.totals_only], [kind, totals], code);
      stored = await world.save(stored, refused);
    }
    const { next, change } = transitionOf(await advance(deps, world.turn(stored.task)));
    assert.equal(change.event.kind, 'started', code);
    assert.deepEqual([next.active?.confirmed, next.active?.totals_only, next.attempts], [true, true, []]);
    // Nothing else of the request has changed, so it is still the same attempt.
    const { usage_details: asked, ...rest } = world.requests[0];
    assert.equal(asked, true);
    assert.deepEqual(world.requests.at(-1), rest);
    assert.deepEqual(world.calls, ['start'], code);
  }
});

test('a refusal without the details is an ordinary failure, and an oversized request costs nothing', async () => {
  const refusal = { code: 'invalid' };
  const cases: [Partial<Attempt>, object, unknown][] = [
    [{ totals_only: true }, refusal, []],
    [{}, { ...refusal, oversized: true }, [['backend', { status: 'unstarted', usd: 0 }]]],
  ];
  for (const [changes, fields, rows] of cases) {
    const { world, deps, stored } = await authoring(changes);
    world.outside.answer = async () => {
      throw Object.assign(new Error('依頼を受け付けられません'), fields);
    };
    const { next } = transitionOf(await advance(deps, world.turn(stored.task)));
    assert.deepEqual([next.state, next.after, next.problem?.code], ['cleaning', 'blocked', 'backend']);
    assert.deepEqual(
      next.attempts?.map(({ code, usage }) => [code, usage]),
      rows,
    );
  }
});

test('a login that is lost after a request was sent proves nothing about the provider', async () => {
  for (const dispatched of [false, true]) {
    const { world, stored } = await authoring({ dispatched });
    // Reading a secret always fails with these dependencies.
    const { next } = transitionOf(await advance(world.deps, world.turn(stored.task)));
    assert.equal(next.problem?.code, dispatched ? 'auth' : 'providers_unavailable');
    const codes = next.attempts?.map(({ code }) => code);
    assert.deepEqual(codes, dispatched ? [] : ['provider_auth']);
  }
});

test('the last running check lets observers start in free slots', async () => {
  const world = createExecution();
  const { task } = await world.keep(loaded(shared('a')));
  world.outside.inspect = report('running');
  assert.equal(await advance(world.deps, world.turn(task)), 'waiting');
  world.outside.inspect = report('running', { passed_checks: 1 });
  assert.equal(await advance(world.deps, world.turn(task, 0)), 'spare');
  const { change } = transitionOf(await advance(world.deps, world.turn(task)));
  assert.equal(change.event.kind, 'overlap');
});
