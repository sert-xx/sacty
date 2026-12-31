import assert from 'node:assert/strict';
import test from 'node:test';

import type { Comparison } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Check, Sample, ToolNeed } from '@sacty/contracts/job';
import type { Reports } from '@sacty/contracts/policy';
import { StoreError } from '@sacty/contracts/store';
import type { Pinned, Preparation, Task, Verification } from '@sacty/contracts/task';
import type { Delta } from '@sacty/contracts/worktree';
import { withOperation } from '@sacty/domain/behavior';
import { sampleKey } from '@sacty/domain/job';
import { bindObservation, observerLenses } from '@sacty/domain/policy';
import { baselineKey, inspectionEvidence } from '@sacty/domain/project';
import { actions } from '@sacty/domain/task';
import { failureFingerprint, observationSeal } from '@sacty/domain/verification';

import { amend } from '../../src/decisions/amendment.js';
import { resume } from '../../src/decisions/progress.js';
import { prepare } from '../../src/engine/prepare.js';
import { acceptVerification } from '../../src/engine/verification.js';
import { evidence } from '../../src/evidence.js';
import { addFeedback } from '../../src/records/feedback.js';
import { afterObservations, recordRun, type Transition } from '../../src/transitions.js';
import { reviewer } from '../support.js';
import {
  attempt,
  candidate,
  check,
  createWorld,
  imageId,
  lint,
  prepared,
  result,
  types,
  unit,
  web,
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
    const { next, change } = await accept(world, task, unprepared);
    assert.deepEqual([next.after, next.problem?.code, next.reworks], ['blocked', 'environment', 0]);
    assert.equal(next.verifications, undefined);
    assert.deepEqual(namesOf(change), [`checks/${task.active?.spec.id}`]);
  }
  // Without a change, a command that does not start is a fault of the environment.
  assert.equal((await fail(world, base, 'check_start')).next.problem?.code, 'environment');
  assert.equal((await fail(world, change, 'check_start')).next.problem?.code, 'check_start');
});

test('a program that the base cannot find waits for a person before any implementation', async () => {
  const world = createWorld();
  const task = await world.keep(checking(world));
  const key = baselineKey(task, world.pinned);
  const checks = [check(unit), check(lint, 127)];
  const held = await accept(world, task, checks);
  assert.deepEqual([held.next.after, held.next.stage, held.next.reworks], ['blocked', 'verify', 0]);
  assert.equal(held.next.problem?.code, 'environment');
  assert.match(held.next.problem?.message ?? '', /変更前の基準版で、検証 2 が/);
  // The record tells the person which program is missing. It is never reused as a success.
  const baseline = { owner: 'task', key, checks, passed: false };
  assert.deepEqual(held.next.environment, { ...prepared, checking: true, baseline });
  assert.deepEqual(namesOf(held.change), ['checks/base']);

  // Only a person can have continued, so the same outcome is no longer a question.
  const continued = await world.save(task, held, attempt('again'));
  const accepted = await accept(world, continued, checks);
  assert.deepEqual([accepted.next.after, accepted.next.stage], ['queued', 'implement']);
  assert.equal(accepted.change.event.kind, 'baseline-failure');
  assert.deepEqual(accepted.next.environment, { ...prepared, baseline });
  await world.save(continued, accepted);

  const passing = await accept(world, continued, [check(unit), check(lint)]);
  assert.equal(passing.change.event.kind, 'baseline');
});

/** An environment without a list of tools, whose survey has named what is therefore unconfirmed. */
const unconfirmed: Preparation = {
  ...prepared,
  survey: { ...prepared.survey, unknown: { web: ['playwright（検証 1）'] } },
};

test('a failure on the base waits for a person while a need is unconfirmed', async () => {
  const world = createWorld();
  const task = await world.keep(checking(world, { environment: { ...unconfirmed, checking: true } }));
  const held = await accept(world, task, broken);
  assert.deepEqual([held.next.after, held.next.stage, held.next.reworks], ['blocked', 'verify', 0]);
  assert.equal(held.next.problem?.code, 'environment');
  const message = held.next.problem?.message ?? '';
  assert.match(message, /検証 1 が終了コード 1 で失敗.*作業環境 web .*未確認です: playwright（検証 1）/);
  // Neither the output nor a verdict about the cause gets into the message.
  assert.doesNotMatch(message, /在庫 want 3|127/);
  // New settings need a new request, and the same failure only needs the existing operation.
  assert.match(message, /登録を直してから新しく依頼.*このまま続ける場合は再試行/);
  assert.deepEqual(namesOf(held.change), ['checks/base']);

  // A known defect can still be repaired: the person continues, and the same outcome is accepted.
  const blocked = await world.save(task, held);
  assert.equal(actions(blocked)[0], 'retry');
  const next = structuredClone(blocked);
  resume({ task: blocked, next, action: { kind: 'retry', revision: blocked.revision } });
  assert.deepEqual([next.state, next.stage, next.problem], ['queued', 'verify', undefined]);
  assert.equal(await prepare(world.deps, world.turn(next)), undefined);
  const change = { event: { kind: 'retry', detail: '' } };
  const continued = await world.save(blocked, { next, change }, attempt('again'));
  // The person is not asked again, even if an unstable check now fails in another way.
  for (const checks of [broken, [check(unit, 2)], [check(unit), check(lint, 127)]]) {
    const accepted = await accept(world, continued, checks);
    assert.deepEqual([accepted.next.after, accepted.next.stage], ['queued', 'implement']);
    assert.equal(accepted.change.event.kind, 'baseline-failure');
  }
});

test('an unconfirmed need alone never holds a task', async () => {
  const environment = { ...unconfirmed, checking: true };
  const world = createWorld();
  const passing = await accept(world, checking(world, { environment }), [check(unit), check(lint)]);
  assert.deepEqual([passing.next.after, passing.next.stage], ['queued', 'implement']);
  assert.equal(passing.change.event.kind, 'baseline');

  // The operator has listed the tools, so the failure is one of the project as before.
  const listed = createWorld((pinned) => {
    pinned.environment = { ...web, tools: { playwright: '' } };
  });
  const known = await accept(listed, checking(listed, { environment }), broken);
  assert.deepEqual([known.next.after, known.next.stage], ['queued', 'implement']);

  // A preparation ends with its report, because no implementation follows it.
  const task = checking(world, { environment });
  const only = await accept(world, { ...task, input: { ...task.input, mode: 'prepare' } }, broken);
  assert.equal(only.next.after, 'delivered');
});

test('a base that fails next to a known conflict goes on, until the change fails in the same way', async () => {
  const verify = ['make', 'verify'];
  const world = createWorld((pinned) => {
    pinned.environment = { ...web, tools: { make: '4.4.1', node: '22.14.0' } };
    pinned.project.checks = [verify];
  });
  const needs = [{ tool: 'go', version: '>=1.24', source: 'ledger/go.mod' }];
  const environment = { ...prepared, checking: true, survey: { ...prepared.survey, needs } };
  const task = checking(world, { environment });
  const shortage = check(verify, 2, 'go -C ledger vet ./...\nmake: go: No such file or directory');
  const known =
    /作業環境 web に登録した道具は.*満たしません: go >=1\.24（ledger\/go\.mod）。.*判定していません/;

  // Whatever the output names, the history tells the contradiction and leaves the cause open.
  const accepted = await accept(world, task, [shortage]);
  const defect = await accept(world, task, [check(verify, 2, 'node desk/check.mjs\nAssertionError')]);
  for (const { next, change } of [accepted, defect]) {
    assert.deepEqual([next.after, next.stage, next.problem], ['queued', 'implement', undefined]);
    assert.equal(change.event.kind, 'baseline-failure');
    assert.match(change.event.detail, known);
    assert.doesNotMatch(change.event.detail, /No such file|AssertionError/);
  }

  // The same failure after the change then waits for a person instead of a repair.
  const edited = await world.edited({ environment: accepted.next.environment });
  const { next } = await accept(world, edited, [shortage]);
  assert.deepEqual([next.after, next.problem?.code, next.reworks], ['blocked', 'environment', 0]);
});

test('a missing program is only left to the author if the image has it', async () => {
  const world = createWorld();
  const onBase = (...checks: Check[]): Partial<Task> => ({
    environment: { ...prepared, baseline: { owner: 'task', key: 'key', checks, passed: true } },
  });
  const earlier: Verification = {
    id: 'earlier',
    image: imageId,
    pin_digest: digest(world.pinned),
    revision: 1,
    candidate_id: 'old',
    digest: 'old',
    check_order: [0, 1, -1],
    count: 3,
  };
  const cases: [name: string, changes: Partial<Task>, checks: Check[], repaired: boolean][] = [
    ['passed on the base', onBase(check(unit), check(lint)), [check(unit, 127)], true],
    ['never ran before', {}, [check(unit, 127)], false],
    ['missing on the base', onBase(check(unit, 127)), [check(unit, 127)], false],
    [
      'conditional check',
      onBase(check(unit), check(lint)),
      [check(unit), check(lint), check(types, 127)],
      false,
    ],
    [
      'passed on an earlier version',
      { verifications: [earlier] },
      [check(unit), check(lint), check(types, 127)],
      true,
    ],
  ];
  for (const [index, [name, changes, checks, repaired]] of cases.entries()) {
    const task = await world.edited({ id: `task-${index}`, ...changes });
    const { next, change } = await accept(world, task, checks);
    const outcome = [next.after, next.problem?.code, next.reworks];
    assert.deepEqual(outcome, repaired ? ['queued', undefined, 1] : ['blocked', 'environment', 0], name);
    // The version and its record stay, so that a person can still ask for a repair.
    assert.deepEqual([next.candidate, next.checks], [candidate, checks], name);
    assert.deepEqual(namesOf(change), ['checks/verify'], name);
    if (repaired) continue;
    const blocked = await world.save(task, { next, change });
    assert.deepEqual(actions(blocked).slice(0, 2), ['retry', 'revise'], name);
  }
});

test('an amendment does not answer the question about the base', async () => {
  const world = createWorld();
  const task = await world.keep(checking(world));
  const checks = [check(unit), check(lint, 127)];
  const blocked = await world.save(task, await accept(world, task, checks));
  assert.ok(actions(blocked).includes('amend'));

  const action = { kind: 'amend', criterion: '単位を表示する', revision: blocked.revision } as const;
  const next = structuredClone(blocked);
  const { detail, objects } = amend({ task: blocked, next, action });
  assert.deepEqual([next.state, next.stage, next.problem], ['queued', 'verify', undefined]);
  assert.deepEqual(next.environment, { ...prepared, checking: true });
  assert.match(detail, /変更前の検証/);
  assert.equal(await prepare(world.deps, world.turn(next)), undefined);

  // The same outcome waits again, and only a base that works leads on by itself.
  const change = { event: { kind: 'amend', detail }, objects };
  const amended = await world.save(blocked, { next, change }, attempt('again'));
  const held = await accept(world, amended, checks);
  assert.deepEqual([held.next.after, held.next.stage], ['blocked', 'verify']);
  assert.equal(held.next.problem?.code, 'environment');
  const passing = await accept(world, amended, [check(unit), check(lint)]);
  assert.deepEqual([passing.next.after, passing.next.stage], ['queued', 'implement']);

  // A pause comes after the person has continued, so that answer stays.
  const paused: Task = { ...blocked, state: 'paused' };
  const resumed = structuredClone(paused);
  amend({ task: paused, next: resumed, action });
  assert.deepEqual([resumed.stage, resumed.environment], ['verify', blocked.environment]);
});

test('a failure that the change has not affected waits for a person instead of a repair', async () => {
  const log = (time: string, line = "ModuleNotFoundError: No module named 'yaml'"): Check =>
    check(unit, 1, `${line}\n\nRan 1 test in ${time}\n\nFAILED (errors=1)`);
  const onBase = (...checks: Check[]): Partial<Task> => ({
    environment: { ...prepared, baseline: { owner: 'task', key: 'key', checks, passed: false } },
  });
  const world = createWorld();
  const task = await world.edited(onBase(log('0.000s')));
  const checks = [log('0.002s')];
  const held = await accept(world, task, checks);
  const { problem, ...stopped } = held.next;
  assert.deepEqual([stopped.after, problem?.code, stopped.reworks], ['blocked', 'environment', 0]);
  assert.match(problem?.message ?? '', /検証 1 が終了コード 1 で.*変更前の基準版でも同じ失敗/);
  assert.doesNotMatch(problem?.message ?? '', /yaml/);
  assert.deepEqual([stopped.candidate, stopped.checks], [candidate, checks]);
  assert.deepEqual(namesOf(held.change), ['checks/verify']);
  assert.deepEqual(actions(await world.save(task, held)).slice(0, 2), ['retry', 'revise']);

  const repaired = async (where: World, changes: Partial<Task>, now: Check[]): Promise<void> => {
    const { next } = await accept(where, await where.edited({ id: 'other', ...changes }), now);
    assert.deepEqual([next.after, next.stage, next.reworks], ['queued', 'implement', 1]);
  };
  await repaired(createWorld(), onBase(log('0.000s')), [log('0.002s', 'AssertionError: 3 != 5')]);
  const setup = { image: imageId, pin_digest: digest(world.pinned) };
  const verifications = [{ ...setup, id: 'v1', revision: 1, candidate_id: 'old', digest: 'old', count: 1 }];
  await repaired(createWorld(), { ...onBase(log('0.000s')), verifications }, checks);

  // An author can still repair what is new next to it.
  const collecting = createWorld(({ project }) => {
    project.collect_failures = true;
  });
  await repaired(collecting, onBase(log('0.000s')), [...checks, check(lint, 1), check(types)]);

  // The record of an inspection looks the same for every finding.
  const inspecting = createWorld(({ project }) => {
    project.inspections = [{ check: 2, title: '書式', scope: 'すべての文書', impact: '読みにくくなります' }];
  });
  const finding = inspectionEvidence(inspecting.pinned.project, 1, check(lint, 1));
  assert.ok(finding);
  await repaired(inspecting, onBase(check(unit), finding), [check(unit), check(lint, 1)]);
});

/** The changed file is in a place that asks for an older version than the environment is listed with. */
const unsuited: Preparation = {
  ...prepared,
  survey: {
    ...prepared.survey,
    needs: [{ tool: 'node', version: '>=20.11 <21', source: 'src/package.json' }],
  },
};
const versions = /src\/stock\.ts: node >=20\.11 <21（src\/package\.json）に対して登録は 22\.14\.0/;

function recent(tools: Record<string, string> | undefined, collect = false): World {
  return createWorld((pinned) => {
    pinned.environment = { ...web, tools };
    pinned.project.collect_failures = collect;
  });
}

test('a success in a place with another version goes on, but says so before the approval', async () => {
  const world = recent({ node: '22.14.0' });
  const task = await world.edited({ environment: unsuited });
  const { next } = await accept(world, task, passed);
  assert.deepEqual([next.after, next.stage, next.problem], ['queued', 'observe', undefined]);
  assert.equal(next.check_notes?.length, 1);
  assert.match(next.check_notes?.[0] ?? '', versions);
  assert.match(next.check_notes?.[0] ?? '', /環境 web に登録した版が合いません.*動作は未確認/);

  // A version that suits and an environment without a list change nothing.
  for (const tools of [{ node: '20.19.0' }, undefined]) {
    const other = recent(tools);
    const { next: plain } = await accept(other, await other.edited({ environment: unsuited }), passed);
    assert.deepEqual(plain.check_notes, []);
  }
});

test('a new version that does not fit is told with the outcome, which stays the same', async () => {
  const path = 'src/.nvmrc';
  const version = { delta: { [path]: { data: 'MjIK' } }, patch: '+22\n' };
  const needs = [{ tool: 'node', version: '20.18.1', source: path }];
  const world = recent({ node: '20.18.1' });
  const task = await world.keep(
    world.draft({
      state: 'running',
      stage: 'verify',
      candidate: { ...candidate, digest: digest(version), paths: [path] },
      active: attempt('verify'),
      environment: { ...prepared, survey: { ...prepared.survey, needs } },
    }),
    [evidence('version/edit', version)],
  );
  const statedVersions = (delta: Delta): ToolNeed[] => {
    assert.deepEqual(delta, version.delta);
    return [{ tool: 'node', version: '22', source: path }];
  };
  const deps = { ...world.deps, statedVersions };
  const { next } = await acceptVerification(deps, world.turn(task), result({ checks: passed }));
  assert.deepEqual([next.after, next.stage, next.problem], ['queued', 'observe', undefined]);
  assert.equal(next.check_notes?.length, 1);
  assert.match(next.check_notes?.[0] ?? '', /node 22（src\/\.nvmrc）に対して登録は 20\.18\.1/);
});

test('a failure in a place with another version waits for a person instead of a repair', async () => {
  const failing = [check(unit), check(lint), check(types, 1, 'private-log')];
  const world = recent({ node: '22.14.0' });
  const task = await world.edited({ environment: unsuited });
  const held = await accept(world, task, failing);
  const { problem, ...stopped } = held.next;
  assert.deepEqual([stopped.after, problem?.code, stopped.reworks], ['blocked', 'environment', 0]);
  assert.match(problem?.message ?? '', versions);
  assert.match(problem?.message ?? '', /検証 3 が終了コード 1 で.*判定できません.*新しく依頼.*修正を依頼/);
  assert.doesNotMatch(problem?.message ?? '', /private-log/);
  assert.match(stopped.check_notes?.[0] ?? '', versions);
  assert.deepEqual([stopped.candidate, stopped.checks], [candidate, failing]);
  assert.deepEqual(namesOf(held.change), ['checks/verify']);
  assert.deepEqual(actions(await world.save(task, held)).slice(0, 2), ['retry', 'revise']);

  const repaired = async (where: World, checks: Check[], changes: Partial<Task> = {}): Promise<void> => {
    const { next } = await accept(where, await where.edited({ environment: unsuited, ...changes }), checks);
    assert.deepEqual([next.after, next.stage, next.reworks], ['queued', 'implement', 1]);
  };
  // The version is no explanation for a check that has worked with it, or for any other failure.
  const proven = recent({ node: '22.14.0' });
  const earlier: Verification = {
    id: 'earlier',
    image: imageId,
    pin_digest: digest(proven.pinned),
    revision: 1,
    candidate_id: 'old',
    digest: 'old',
    check_order: [0, 1, -1],
    count: 3,
  };
  await repaired(proven, failing, { verifications: [earlier] });
  await repaired(recent({ node: '22.14.0' }), broken);
  await repaired(recent({ node: '22.14.0' }, true), [check(unit, 1), check(lint), check(types, 1)]);
  await repaired(recent({ node: '20.19.0' }), failing);
  await repaired(recent(undefined), failing);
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
  // That the selected checks ran is part of the history. It is nothing to beware of.
  assert.deepEqual(verified.check_notes, []);
  const { detail } = transition.change.event;
  assert.match(detail, /^検証 3 件（変更箇所に対応する 1 件を含む）がすべて成功しました。/);

  const [run, ...others] = verified.verifications ?? [];
  assert.equal(others.length, 0);
  assert.deepEqual([run.id, run.revision, run.count, run.failed], ['verify', verified.revision, 3, undefined]);
  assert.deepEqual([run.pin_digest, run.check_order], [digest(world.pinned), [0, 1, -1]]);
  await world.deps.tasks.confirm(verified, 'checks/verify', run.record_digest);

  // Without an orchestrator, the reviewers come next.
  const { next } = await accept(world, { ...task, agent_names: {} }, passed);
  assert.deepEqual([next.stage, next.check_seal], ['review', undefined]);
});

test('a success records what the settings tell about the network, without a warning', async () => {
  const separate = createWorld();
  const shared = createWorld(({ backend }) => {
    backend.workspace = 'task';
  });
  const cases: [World, RegExp][] = [
    [separate, /ネットワークなしで起動する設定/],
    [shared, /検証中の通信は止めていません/],
  ];
  for (const [world, expected] of cases) {
    const base = await accept(world, checking(world), [check(unit), check(lint)]);
    assert.equal(base.change.event.kind, 'baseline');
    assert.match(base.change.event.detail, expected);

    const { next, change } = await accept(world, await world.edited(), passed);
    assert.equal(change.event.kind, 'verified');
    assert.match(change.event.detail, expected);
    // Later stages receive the notes, and this one is not about the change.
    assert.deepEqual(next.check_notes, []);
  }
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
  const note = { revision, ref, mode: 'watch', reason: '再発を追跡します' } as const;
  const { acts } = await addFeedback(world.deps, id, note, reviewer);
  assert.deepEqual(acts, [{ revision: revision + 1, by: reviewer }]);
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

  const returned = await accept(world, task, broken);
  const { next } = returned;
  assert.deepEqual(next.verifications?.at(-1)?.matches, { 1: { task: 'first', ref: 'check-2-1' } });
  const notes = next.check_notes ?? [];
  assert.equal(notes.length, 2);
  assert.match(notes[0], /失敗（r1）から成功（r2）に変わった後、再び失敗しました。前回の失敗と.*一致します/);
  assert.match(notes[1], /別の依頼で追跡中の失敗/);
  // The link neither excuses the failure nor reaches the author.
  assert.deepEqual([next.stage, next.reworks], ['implement', 1]);
  assert.match(next.repair ?? '', /再び失敗しました/);
  assert.doesNotMatch(next.repair ?? '', /別の依頼|first/);
  // Who watches the other task stays in the record of that task.
  for (const text of [reviewer.id, reviewer.name]) assert.ok(!saved(returned).includes(text));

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
