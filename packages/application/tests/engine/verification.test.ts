import assert from 'node:assert/strict';
import test from 'node:test';

import type { Comparison } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Check, Sample } from '@sacty/contracts/job';
import type { Reports } from '@sacty/contracts/policy';
import { StoreError } from '@sacty/contracts/store';
import type { Pinned, Task, Verification } from '@sacty/contracts/task';
import { withOperation } from '@sacty/domain/behavior';
import { sampleKey } from '@sacty/domain/job';
import { bindObservation, observerLenses } from '@sacty/domain/policy';
import { baselineKey } from '@sacty/domain/project';
import { failureFingerprint, observationSeal } from '@sacty/domain/verification';

import { acceptVerification } from '../../src/engine/verification.js';
import { addFeedback } from '../../src/records/feedback.js';
import { afterObservations, recordRun, type Transition } from '../../src/transitions.js';
import {
  attempt,
  candidate,
  check,
  createWorld,
  lint,
  prepared,
  result,
  types,
  unit,
  type World,
} from './environment-support.js';

const passed = [check(unit), check(lint), check(types)];
const broken = [check(unit, 1, 'FAIL 在庫 want 3')];
const reports: Reports = Object.fromEntries(
  observerLenses().map((lens) => [
    lens,
    bindObservation({ summary: '確認しました', signals: [] }, lens, candidate.digest),
  ]),
);

function accept({ deps, turn }: World, task: Task, checks: Check[]): Promise<Transition> {
  return acceptVerification(deps, turn(task), result({ checks }));
}

function fail({ deps, turn }: World, task: Task, code: string): Promise<Transition> {
  return acceptVerification(deps, turn(task), result({ problem: { code, message: '確認できません' } }));
}

function namesOf({ objects = [] }: Transition['change']): string[] {
  return objects.map(({ name }) => name);
}

/** Everything that a transition saves, as text. */
function saved({ next, change: { objects = [] } }: Transition): string {
  return JSON.stringify(next) + Buffer.concat(objects.map(({ data }) => data)).toString();
}

/** A task whose unchanged base is being checked. */
function checking({ draft }: World, changes: Partial<Task> = {}): Task {
  const environment = { ...prepared, checking: true };
  return draft({ state: 'running', stage: 'verify', environment, active: attempt('base'), ...changes });
}

test('the outcome on the base is kept, but never counts as a verification', async () => {
  const world = createWorld();
  const task = checking(world);
  const before = structuredClone(task);
  const key = baselineKey(task, world.pinned);
  const outcomes: [Check[], string][] = [
    [[check(unit), check(lint)], 'baseline'],
    [broken, 'baseline-failure'],
  ];
  for (const [checks, kind] of outcomes) {
    const { next, change } = await accept(world, task, checks);
    assert.deepEqual([next.after, next.stage, next.reworks], ['queued', 'implement', 0]);
    const baseline = { owner: 'task', key, checks, passed: kind === 'baseline' };
    assert.deepEqual(next.environment, { ...prepared, baseline });
    assert.equal(change.event.kind, kind);
    assert.deepEqual(namesOf(change), [`${kind}/${key}`]);
    assert.deepEqual([next.checks, next.checked, next.verifications], [undefined, undefined, undefined]);
  }
  assert.deepEqual(task, before);

  const only = checking(world, { input: { ...task.input, mode: 'prepare' } });
  assert.equal((await accept(world, only, broken)).next.after, 'delivered');
});

test('an incomplete record of the base proves nothing', async () => {
  const world = createWorld();
  const task = checking(world);
  const records = [[], [check(unit)], [check(lint), check(unit)], [...broken, check(lint)], passed];
  for (const checks of records) {
    await assert.rejects(accept(world, task, checks), { code: 'invalid' });
  }
});

test('an image that cannot run the checks uses up no repair', async () => {
  const world = createWorld();
  const base = checking(world);
  const change = await world.edited();
  const unprepared = [check(['node', 'sacty-npm.mjs', 'test'], 78)];
  for (const task of [base, change]) {
    const { next } = await accept(world, task, unprepared);
    assert.deepEqual([next.after, next.problem?.code, next.reworks], ['blocked', 'environment', 0]);
    assert.equal(next.verifications, undefined);
  }
  // Without a change, a command that does not start is a fault of the environment.
  assert.equal((await fail(world, base, 'check_start')).next.problem?.code, 'environment');
  assert.equal((await fail(world, change, 'check_start')).next.problem?.code, 'check_start');
});

test('what ran in another image or for another base is no evidence', async () => {
  const world = createWorld();
  const active = attempt('verify');
  const foreign: Partial<Task>[] = [
    { active: { ...active, spec: { ...active.spec, image: 'worker' } } },
    { active: undefined },
    { base: 'decade' },
    { environment: { ...prepared, image: 'web:next' } },
  ];
  const requested: Partial<Task>[] = [
    { candidate },
    { inspecting: true },
    { environment: { ...prepared, checking: true } },
  ];
  for (const request of requested) {
    for (const changes of foreign) {
      const task = world.draft({ state: 'running', stage: 'verify', active, ...request, ...changes });
      await assert.rejects(accept(world, task, passed), { code: 'snapshot' });
    }
  }
});

test('an inspection ends with a report without its command and its log', async () => {
  const world = createWorld(({ project }) => {
    project.inspections = [{ check: 2, title: '書式', scope: 'すべての文書', impact: '読みにくくなります' }];
  });
  const task = world.draft({
    state: 'running',
    stage: 'verify',
    inspecting: true,
    active: attempt('inspect'),
  });
  const report = await accept(world, task, [check(lint, 1)]);
  const { next } = report;
  assert.deepEqual([next.after, next.stage, next.inspecting], ['delivered', 'respond', undefined]);
  assert.match(report.change.event.detail, /適合 0 件、違いあり 1 件、検査不能 0 件/);
  assert.match(saved(report), /すべての文書/);
  assert.doesNotMatch(saved(report), /private-log|"lint"/);

  for (const code of ['timeout', 'check_start', 'check_io']) {
    const unfinished = await fail(world, task, code);
    assert.equal(unfinished.next.after, 'delivered');
    assert.match(unfinished.change.event.detail, /適合 0 件、違いあり 0 件、検査不能 1 件/);
  }
  assert.equal((await fail(world, task, 'cli')).next.after, 'blocked');
  for (const checks of [[], [check(unit)], [check(lint), check(unit)]]) {
    await assert.rejects(accept(world, task, checks), { code: 'invalid' });
  }
  await assert.rejects(accept(world, { ...task, candidate }, [check(lint)]), { code: 'snapshot' });
});

test('a success is bound to the version, its checks and the settings', async () => {
  const world = createWorld();
  const task = await world.edited({ retries: 1 });
  const transition = await accept(world, task, passed);
  assert.equal(transition.next.after, 'queued');
  const verified = await world.save(task, transition);
  assert.deepEqual([verified.stage, verified.retries, verified.reworks], ['observe', 0, 0]);
  assert.deepEqual([verified.checked, verified.check_seal], [candidate.digest, digest(passed)]);
  assert.deepEqual(verified.check_notes, ['変更箇所に対応する登録済みの検証 1 件を実行しました。']);

  const [run, ...others] = verified.verifications ?? [];
  assert.equal(others.length, 0);
  assert.deepEqual([run.id, run.revision, run.count, run.failed], ['verify', verified.revision, 3, undefined]);
  assert.deepEqual([run.pin_digest, run.check_order], [digest(world.pinned), [0, 1, -1]]);
  await world.deps.tasks.confirm(verified, 'checks/verify', run.record_digest);

  // Without an orchestrator, the reviewers come next.
  const { next } = await accept(world, { ...task, agent_names: {} }, passed);
  assert.deepEqual([next.stage, next.check_seal], ['review', undefined]);
});

test('checks that differ from the registered ones verify nothing', async () => {
  const world = createWorld();
  const task = await world.edited();
  const records = [
    [],
    [check(unit), check(lint)],
    [check(lint), check(unit), check(types)],
    [check(unit), check(lint), check(['true'])],
    [...broken, check(lint)],
    [...passed, check(unit)],
  ];
  for (const checks of records) {
    await assert.rejects(accept(world, task, checks), { code: 'invalid' });
  }

  // The paths select the checks, so they must be those of the stored version.
  const narrowed = { ...task, candidate: { ...candidate, paths: ['docs/stock.md'] } };
  await assert.rejects(accept(world, narrowed, passed.slice(0, 2)), { code: 'snapshot' });
  world.memory.contents.set('task/version/edit', Buffer.from('{}'));
  await assert.rejects(accept(world, task, passed), { code: 'snapshot' });
});

test('early reports only outlast a success under the same settings', async () => {
  const world = createWorld(({ project }) => {
    project.overlap_observations = true;
  });
  const workspace = { spec: attempt('space').spec, loaded: true, expires: 1 };
  const draft = world.draft({ candidate, reports });
  const observation_seal = observationSeal(draft, world.pinned);
  assert.ok(observation_seal);
  const peers = [attempt('peer', 'observe')];
  const task = await world.edited({ reports, observation_seal, workspace, peers });

  const { next: kept } = await accept(world, task, passed);
  assert.deepEqual([kept.stage, kept.reports], ['decide', reports]);
  assert.equal(kept.workspace?.retire, undefined);

  const { next: outdated } = await accept(world, { ...task, guidance: '別の方針' }, passed);
  assert.deepEqual([outdated.stage, outdated.reports], ['observe', undefined]);
  assert.equal(outdated.observation_seal, undefined);

  // The observers of a failed version still run, so their environment has to go.
  const { next: failed } = await accept(world, task, broken);
  assert.deepEqual([failed.stage, failed.reports], ['implement', undefined]);
  assert.equal(failed.workspace?.retire, true);
});

test('one repair answers every failure, and its log stays in the record', async () => {
  const world = createWorld(({ project }) => {
    project.collect_failures = true;
  });
  const task = await world.edited({ checked: candidate.digest, check_seal: 'old' });
  const { next } = await accept(world, task, [...broken, check(lint), check(types, 2)]);
  assert.deepEqual([next.after, next.stage, next.reworks], ['queued', 'implement', 1]);
  assert.deepEqual([next.checked, next.check_seal], [undefined, undefined]);
  assert.match(next.repair ?? '', /検証 1 が終了コード 1 で.*検証 3 が終了コード 2 で/);
  assert.doesNotMatch(next.repair ?? '', /在庫 want 3|private-log/);
  const [run] = next.verifications ?? [];
  assert.equal(run.failed, 1);
  assert.deepEqual(Object.keys(run.additional_failures ?? {}), ['3']);
});

test('an inspection that did not work is not left to the author', async () => {
  const world = createWorld(({ project }) => {
    project.inspections = [{ check: 2, title: '書式', scope: 'すべての文書', impact: '読みにくくなります' }];
  });
  const task = await world.edited();
  const stopped = await accept(world, task, [check(unit), check(lint, 2, 'hidden-log')]);
  const { next } = stopped;
  assert.deepEqual([next.after, next.problem?.code, next.reworks], ['blocked', 'inspection_unavailable', 0]);
  assert.match(saved(stopped), /コマンド非表示/);
  assert.doesNotMatch(saved(stopped), /hidden-log|"lint"/);

  const found = await accept(world, task, [check(unit), check(lint, 1, 'hidden-log')]);
  assert.deepEqual([found.next.stage, found.next.reworks], ['implement', 1]);
});

/** Another task that has stopped at the same failure, which a person now watches. */
async function watch(world: World, id: string): Promise<void> {
  const task = await world.edited({ id, reworks: 2 });
  const { revision, state } = await world.save(task, await accept(world, task, broken));
  assert.equal(state, 'blocked');
  const ref = `check-${revision}-1`;
  await addFeedback(world.deps, id, { revision, ref, mode: 'watch', reason: '再発を追跡します' });
}

test('a watched failure of another task never hides that this one has returned', async () => {
  const world = createWorld();
  await watch(world, 'first');
  await watch(world, 'second');
  const old = { candidate_id: 'old', count: 1 };
  const verifications: Verification[] = [
    { ...old, id: 'a', revision: 1, digest: 'a', failed: 1, diagnostic: failureFingerprint(broken[0]) },
    { ...old, id: 'b', revision: 2, digest: 'b' },
  ];
  const task: Task = { ...(await world.edited()), revision: 3, verifications };

  const { next } = await accept(world, task, broken);
  assert.deepEqual(next.verifications?.at(-1)?.matches, { 1: { task: 'first', ref: 'check-2-1' } });
  const notes = next.check_notes ?? [];
  assert.equal(notes.length, 2);
  assert.match(notes[0], /失敗（r1）から成功（r2）に変わった後、再び失敗しました。前回の失敗と.*一致します/);
  assert.match(notes[1], /別の依頼で追跡中の失敗/);
  // The link neither excuses the failure nor reaches the author.
  assert.deepEqual([next.stage, next.reworks], ['implement', 1]);
  assert.match(next.repair ?? '', /再び失敗しました/);
  assert.doesNotMatch(next.repair ?? '', /別の依頼|first/);

  // A damaged record does not hide the next one, but a lost connection is no answer.
  world.memory.contents.set('first/checks/verify', Buffer.from('{}'));
  const other = await accept(world, task, broken);
  assert.deepEqual(other.next.verifications?.at(-1)?.matches, { 1: { task: 'second', ref: 'check-2-1' } });
  const store = { ...world.deps.store, objectOwners: async () => Promise.reject(new StoreError('database')) };
  const offline = { ...world, deps: { ...world.deps, store } };
  await assert.rejects(accept(offline, task, broken), { code: 'database' });

  const different = await accept(world, task, [check(unit, 1, 'FAIL 在庫 want 4')]);
  assert.equal(different.next.verifications?.at(-1)?.matches, undefined);
});

const comparison: Comparison = { command: ['/usr/bin/node', 'probe.mjs'], input: '在庫の操作' };
const operation = '{"stock":1}';

function sample(id: string, value: string): Sample {
  return { key: sampleKey(id, comparison.command, operation), status: 'ok', value };
}

/** A verified task whose operation is being measured on the base. */
async function measuring(): Promise<{ world: World; task: Task }> {
  const world = createWorld(({ project }) => {
    project.comparison = comparison;
  });
  const edited = await world.edited();
  const verified = await world.save(edited, await accept(world, edited, passed));
  const next: Task = { ...structuredClone(verified), reports };
  afterObservations(next, world.pinned);
  assert.ok(next.measuring);
  const proposal = { summary: '在庫を減らす', signals: [], probe_input: operation };
  const run = withOperation(next.measuring, 'probe', proposal);
  const proposed = recordRun(next, run, { kind: 'operation', detail: '' });
  return { world, task: await world.save(verified, proposed, attempt('before')) };
}

test('both versions are measured before the decision', async () => {
  const { world, task } = await measuring();
  const { deps, turn, save } = world;
  const base = await acceptVerification(deps, turn(task), result({ sample: sample('before', '{"left":1}') }));
  assert.equal(base.change.event.kind, 'measured_base');
  assert.deepEqual([base.next.after, base.next.stage], ['queued', 'verify']);

  const half = await save(task, base, attempt('after'));
  const reply = result({ sample: sample('after', '{"left":0}') });
  const { next, change } = await acceptVerification(deps, turn(half), reply);
  assert.equal(change.event.kind, 'measured');
  assert.deepEqual(namesOf(change), ['behavior/after']);
  assert.deepEqual([next.stage, next.measuring], ['decide', undefined]);
  assert.deepEqual([next.behavior?.length, next.behavior?.[0].status], [1, 'different']);
  assert.deepEqual([next.checked, next.reports], [candidate.digest, reports]);
});

test('a measurement of another attempt, operation or setup is rejected', async () => {
  const { world, task } = await measuring();
  const { deps, turn, pinned, memory } = world;
  const reply = result({ sample: sample('before', '{"left":1}') });
  const late = sample('earlier', '{"left":1}');
  for (const wrong of [{ sample: late }, {}, { checks: passed }]) {
    await assert.rejects(acceptVerification(deps, turn(task), result(wrong)), { code: 'invalid' });
  }

  const setups = [undefined, { ...comparison, command: ['/usr/bin/node', 'other.mjs'] }];
  for (const setup of setups) {
    const changed: Pinned = { ...pinned, project: { ...pinned.project, comparison: setup } };
    await assert.rejects(acceptVerification(deps, turn(task, changed), reply), { code: 'snapshot' });
  }

  const { next } = await fail(world, task, 'timeout');
  assert.equal(next.after, 'blocked');
  assert.deepEqual([next.measuring, next.reports], [task.measuring, reports]);
  memory.contents.set('task/behavior/probe', Buffer.from('{}'));
  await assert.rejects(acceptVerification(deps, turn(task), reply), { code: 'snapshot' });
});
