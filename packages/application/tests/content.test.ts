import assert from 'node:assert/strict';
import test from 'node:test';

import { digest } from '@sacty/contracts/digest';
import type { Check, RepairBase } from '@sacty/contracts/job';
import type { Brief, DecisionRecord } from '@sacty/contracts/policy';
import { StoreError, type Object as StoredObject } from '@sacty/contracts/store';
import type { BehaviorRun, Feedback, Pinned, Task, Version } from '@sacty/contracts/task';
import type { Delta, File, Files } from '@sacty/contracts/worktree';
import { startRun, withoutOperation } from '@sacty/domain/behavior';
import { index } from '@sacty/domain/job';
import { bindObservation, observerLenses } from '@sacty/domain/policy';
import { criteria, judgmentBasis, target } from '@sacty/domain/task';
import { apply, createFile, limitMessage } from '@sacty/domain/worktree';

import {
  confirmDecisions,
  confirmRuns,
  gather,
  readBase,
  readManifest,
  startingPoint,
  takeOriginals,
  workingDelta,
  workingFiles,
} from '../src/content.js';
import { evidence } from '../src/evidence.js';
import { openTasks } from '../src/tasks.js';
import { memoryStore, newTask, pinnedSettings, type MemoryStore } from './support.js';

const stock = 'src/stock.ts';
const view = 'src/view.ts';
const added = 'src/new.ts';
const base: Files = { [stock]: file('1\n'), [view]: file('1\n') };
const manifest = index({ commit: 'c0ffee', files: base, excluded: 0, reserved_dirs: { secrets: true } });

const comparison = { command: ['node', 'probe.mjs'], input: '出庫数' };
const unmeasured = pinnedSettings(60);
const pinned: Pinned = { ...unmeasured, project: { ...unmeasured.project, comparison } };
const passing: Check = {
  command: ['npm', 'test'],
  exit: 0,
  output: '1 件成功',
  truncated: false,
  duration_ms: 1,
};

function file(text: string): File {
  return createFile(Buffer.from(text));
}

/** A stored task at its implementation. The runtime fetches the base if the source is remote. */
async function open(changes: Partial<Task> = {}, objects: StoredObject[] = []) {
  const store = memoryStore();
  const tasks = openTasks(store);
  const files = changes.remote_source === true ? {} : base;
  const draft = newTask({
    stage: 'implement',
    source_digest: digest(files),
    manifest_digest: digest(manifest),
    ...changes,
  });
  const { task } = await tasks.create({ key: 'key', input_hash: 'hash' }, draft, {
    event: { kind: 'created', detail: '' },
    objects: [evidence('base', files), evidence('manifest', manifest), ...objects],
  });
  return { contents: store.contents, deps: { tasks }, task };
}

/** Neither an altered nor a lost original may be used. */
async function needs(
  contents: MemoryStore['contents'],
  name: string,
  read: () => Promise<unknown>,
): Promise<void> {
  const key = `task/${name}`;
  const data = contents.get(key);
  assert.ok(data, name);
  await read();
  contents.set(key, Buffer.from('[]'));
  await assert.rejects(read(), { code: 'snapshot' }, name);
  contents.delete(key);
  await assert.rejects(read(), { code: 'snapshot' }, name);
  contents.set(key, data);
}

/** Adds a version that passed its checks, and its comparison without a usable operation. */
function addVersion(task: Task, id: string, text: string): { next: Task; objects: StoredObject[] } {
  const version: Version = { delta: { [stock]: file(text) }, patch: `+${text}` };
  const content = digest(version);
  const next: Task = {
    ...task,
    candidate: { id, digest: content, paths: [stock], added: 1, deleted: 1, summary: '' },
    checks: [passing],
    checked: content,
    check_seal: digest([passing]),
  };
  const reports = observerLenses().map((lens) =>
    bindObservation({ summary: '確認しました', signals: [] }, lens, target(next)),
  );
  next.reports = Object.fromEntries(reports.map((report) => [report.lens, report]));
  const start = startRun(next, criteria(next), comparison, pinned.backend.image);
  const run = withoutOperation(start, `probe-${id}`);
  next.behavior = [...(task.behavior ?? []), run];
  return { next, objects: [evidence(`version/${id}`, version), evidence(`behavior/probe-${id}`, run)] };
}

/** Measured versions named v1, v2 and so on, and the decision to repair the last one. */
function sentBack(from: RepairBase, texts = ['0\n', '2\n']): { draft: Task; objects: StoredObject[] } {
  let draft: Task = { ...newTask({ source_digest: digest(base) }), revision: 0, created: 0, updated: 0 };
  const objects: StoredObject[] = [];
  for (const [i, text] of texts.entries()) {
    const version = addVersion(draft, `v${i + 1}`, text);
    draft = version.next;
    objects.push(...version.objects);
  }
  assert.ok(draft.candidate);
  const decision: DecisionRecord = {
    id: 'decide',
    candidate_id: draft.candidate.id,
    digest: draft.candidate.digest,
    ...judgmentBasis(draft),
    judgment: {
      verdict: 'change',
      action: '下限を直す',
      responses: [{ ref: 'comparison-1', use: 'fix', reason: '結果を確認できない' }],
      repair_from: from,
    },
  };
  objects.push(evidence('decision/decide', decision));
  return { draft: { ...draft, stage: 'implement', repair: '下限を直す', decisions: [decision] }, objects };
}

test('only the runtime brings originals, and exactly those of the changed files', async () => {
  const settings: Pick<Pinned, 'reserved_dirs'> = { reserved_dirs: { keys: true } };
  const changes: Delta = { [stock]: file('0\n'), [added]: file('0\n') };
  const originals: Files = { [stock]: base[stock] };

  const local = await open();
  assert.deepEqual(await takeOriginals(local.deps, local.task, settings, { changes }), {
    base,
    originals: {},
    reserved: settings.reserved_dirs,
  });
  await assert.rejects(takeOriginals(local.deps, local.task, settings, { changes, originals }), {
    code: 'invalid',
  });

  const remote = await open({ remote_source: true });
  const take = (sent: Files) => takeOriginals(remote.deps, remote.task, settings, { changes, originals: sent });
  assert.deepEqual(await take(originals), { base: originals, originals, reserved: { secrets: true } });
  const refused: Files[] = [
    {},
    { [stock]: file('2\n') },
    { [stock]: { ...base[stock], executable: true } },
    { ...originals, [view]: base[view] },
    { ...originals, [added]: file('0\n') },
  ];
  for (const sent of refused) await assert.rejects(take(sent), { code: 'snapshot' });
  await needs(remote.contents, 'manifest', () => take(originals));
});

test('an original that an earlier reply brought is not stored again', async () => {
  const earlier: Files = { [stock]: base[stock] };
  const { deps, task, contents } = await open({ remote_source: true, originals: { first: digest(earlier) } }, [
    evidence('original/first', earlier),
  ]);
  const changes: Delta = { [stock]: null, [view]: file('0\n') };
  const take = () => takeOriginals(deps, task, {}, { changes, originals: base });
  const taken = await take();
  assert.deepEqual(taken.base, base);
  assert.deepEqual(taken.originals, { [view]: base[view] });
  await needs(contents, 'original/first', take);

  const moved = await open({ remote_source: true, base: 'another' });
  await assert.rejects(readManifest(moved.deps, moved.task), { code: 'snapshot' });
});

test('work is sent and accepted from the same files, wherever the base comes from', async () => {
  const version: Version = { delta: { [stock]: file('2\n') }, patch: '+2\n' };
  const draft: Delta = { [stock]: file('0\n'), [view]: null };
  const candidate = {
    id: 'edit',
    digest: digest(version),
    paths: [stock],
    added: 1,
    deleted: 1,
    summary: '',
  };
  const merge = { id: 'part', digest: digest(draft), summary: '表示' };
  const objects = [
    evidence('version/edit', version),
    evidence('merge/part', draft),
    evidence('original/all', base),
  ];
  const cases: { changes: Partial<Task>; expected: Delta; original: string }[] = [
    { changes: {}, expected: {}, original: 'base' },
    { changes: { candidate }, expected: version.delta, original: 'version/edit' },
    { changes: { candidate, merge, auto_planned: true }, expected: draft, original: 'merge/part' },
  ];
  for (const remote of [false, true]) {
    for (const { changes, expected, original } of cases) {
      const { deps, task, contents } = await open(
        { ...changes, remote_source: remote, originals: { all: digest(base) } },
        objects,
      );
      const start = async (): Promise<Files> => workingFiles(deps, task, await readBase(deps, task));
      assert.deepEqual(await workingDelta(deps, task), expected);
      assert.deepEqual(await start(), apply(base, expected));
      await needs(contents, original, start);
    }
  }

  const { deps, task } = await open({ merge, auto_planned: true }, objects);
  await assert.rejects(workingFiles(deps, task, {}), { code: 'snapshot' });
});

test('merged work without a division of the work is never continued', async () => {
  const draft: Delta = { [stock]: file('0\n') };
  const merge = { id: 'part', digest: digest(draft), summary: '表示' };
  const brief: Brief = {
    goal: '在庫がない商品も表示する',
    criteria: ['在庫がなければ 0 を表示する'],
    approach: ['表示を直す', '試験を足す'],
    excludes: [],
    question: '',
    parallel: true,
  };
  const schedule = { id: 'plan', revision: 1, trigger: '型', schedule: { reason: '', groups: [] } };
  const start = async (changes: Partial<Task>): Promise<Delta> => {
    const { deps, task } = await open({ merge, ...changes }, [evidence('merge/part', draft)]);
    return workingDelta(deps, task);
  };
  const divided: Partial<Task>[] = [
    { brief },
    { auto_planned: true },
    { schedules: [schedule] },
    { work_order: { trigger: '型' }, parts: [{}, {}] },
    { work_order: { trigger: '型' }, stage: 'replan' },
  ];
  for (const changes of divided) assert.deepEqual(await start(changes), draft);
  const unrelated: Partial<Task>[] = [
    {},
    { auto_planned: true, parts: [{}, {}] },
    { auto_planned: true, stage: 'verify' },
    { auto_planned: true, agent_names: { implement: 'author' } },
  ];
  for (const changes of unrelated) await assert.rejects(start(changes), { code: 'snapshot' });
});

test('a repair starts from the version that the decision has chosen', async () => {
  const chain = ['decision/decide', 'behavior/probe-v2'];
  const cases: { from: RepairBase; expected: Delta; originals: string[] }[] = [
    { from: 'original', expected: {}, originals: chain },
    {
      from: 'previous',
      expected: { [stock]: file('0\n') },
      originals: [...chain, 'behavior/probe-v1', 'version/v1'],
    },
    { from: 'current', expected: { [stock]: file('2\n') }, originals: ['version/v2'] },
  ];
  for (const { from, expected, originals } of cases) {
    const { draft, objects } = sentBack(from);
    const { deps, task, contents } = await open(draft, objects);
    assert.equal(startingPoint(task), from === 'current' ? undefined : from);
    assert.deepEqual(await workingDelta(deps, task), expected);
    for (const name of originals) await needs(contents, name, () => workingDelta(deps, task));
  }

  const { draft, objects } = sentBack('previous', ['0\n']);
  const { deps, task } = await open(draft, objects);
  await assert.rejects(workingDelta(deps, task), { code: 'snapshot' });
});

test('a comparison is confirmed as one chain that ends at the current version', async () => {
  const { draft, objects } = sentBack('current');
  const { deps, task, contents } = await open(draft, objects);
  const confirm = (changes: Partial<Task> = {}, settings = pinned): Promise<void> =>
    confirmRuns(deps, { ...task, ...changes }, settings);
  for (const name of ['behavior/probe-v1', 'behavior/probe-v2']) {
    await needs(contents, name, () => confirm());
  }

  const { behavior: runs = [] } = task;
  const broken: Partial<Task>[] = [
    { behavior: [] },
    { behavior: runs.slice(0, 1) },
    { behavior: runs.slice(1) },
    { reports: {} },
    { checked: 'another' },
  ];
  for (const changes of broken) await assert.rejects(confirm(changes), { code: 'snapshot' });

  await assert.rejects(confirm({}, unmeasured), { code: 'snapshot' });
  await confirm({ behavior: [] }, unmeasured);
});

test('an unfinished comparison only continues for the version that it was started for', async () => {
  const { draft, objects } = sentBack('current');
  const started = startRun(draft, criteria(draft), comparison, pinned.backend.image);
  const proposed: BehaviorRun = {
    ...started,
    id: 'propose',
    probe_id: 'propose',
    summary: '残数を超える出庫',
    input: '{"qty":2}',
  };
  const { deps, task, contents } = await open(draft, [...objects, evidence('behavior/propose', proposed)]);
  const confirm = (measuring: BehaviorRun): Promise<void> => confirmRuns(deps, { ...task, measuring }, pinned);
  await confirm(started);
  await needs(contents, 'behavior/propose', () => confirm(proposed));

  const changes: Partial<BehaviorRun>[] = [
    { candidate_id: 'v1' },
    { previous_id: 'probe-v1' },
    { binding: 'another' },
    { image: 'another' },
    { status: 'same' },
  ];
  for (const change of changes) {
    await assert.rejects(confirm({ ...started, ...change }), { code: 'snapshot' });
    await assert.rejects(confirm({ ...proposed, ...change }), { code: 'snapshot' });
  }
});

test('carried problems need the originals of their decisions and of the notes about them', async () => {
  const { draft, objects } = sentBack('current');
  const note: Feedback = { revision: 5, ref: 'decision-1', mode: 'withdraw', reason: '対象外でした' };
  // Nothing about a check is carried, so its original is not read.
  const other: Feedback = { revision: 6, ref: 'check-1-1', mode: 'withdraw', reason: '環境の障害でした' };
  const { deps, task, contents } = await open({ ...draft, feedback: [note, other], carry_corrections: true }, [
    ...objects,
    evidence('feedback/5', note),
  ]);
  for (const name of ['decision/decide', 'feedback/5']) {
    await needs(contents, name, () => confirmDecisions(deps, task));
  }
  contents.clear();
  await confirmDecisions(deps, { ...task, carry_corrections: false });
});

test('a group is merged with the reply that completes it', async () => {
  const merged: Delta = { [view]: null };
  const first: Delta = { [stock]: file('0\n') };
  const second: Delta = { [added]: file('0\n') };
  const { deps, task, contents } = await open(
    {
      merge: { id: 'before', digest: digest(merged), summary: '型' },
      work_order: { trigger: '分担' },
      parts: [
        { id: 'a', digest: digest(first), summary: '表示' },
        { id: 'b', digest: digest(second), summary: '試験', dependency: '一覧の変更が必要' },
        {},
      ],
    },
    [evidence('merge/before', merged), evidence('part/a', first)],
  );
  const complete = (delta: Delta) => gather(deps, task, base, { id: 'b', delta });
  assert.deepEqual(await complete(second), {
    draft: { ...merged, ...first, ...second },
    summary: '型 / 表示 / 試験',
    issue: '一覧の変更が必要',
    conflict: false,
  });
  for (const name of ['merge/before', 'part/a']) await needs(contents, name, () => complete(second));
  // Only the reply itself can do without an original.
  await assert.rejects(gather(deps, task, base), { code: 'snapshot' });

  const disputed = await complete({ ...second, [stock]: file('2\n') });
  assert.deepEqual(disputed.draft, { ...merged, ...second });
  assert.equal(disputed.conflict, true);
  assert.match(disputed.issue, /^一覧の変更が必要 \/ .*src\/stock\.ts/);
});

test('a group that exceeds a limit together names it', async () => {
  const many = (directory: string): Delta =>
    Object.fromEntries(Array.from({ length: 10_001 }, (_, i) => [`${directory}/${i}.ts`, file('')]));
  const first = many('a');
  const { deps, task } = await open({ parts: [{ id: 'a', digest: digest(first) }, { id: 'b' }] }, [
    evidence('part/a', first),
  ]);
  await assert.rejects(
    gather(deps, task, base, { id: 'b', delta: many('b') }),
    (error) => limitMessage(error) !== '',
  );
});

test('a failed connection is not taken for altered work', async () => {
  const { draft, objects } = sentBack('previous');
  const { task } = await open(draft, objects);
  const tasks = openTasks({
    ...memoryStore(),
    object: async () => {
      throw new StoreError('database');
    },
  });
  const deps = { tasks };
  await assert.rejects(readBase(deps, task), { code: 'database' });
  await assert.rejects(workingFiles(deps, task, base), { code: 'database' });
  await assert.rejects(confirmRuns(deps, task, pinned), { code: 'database' });
});
