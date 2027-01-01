import assert from 'node:assert/strict';
import test from 'node:test';

import { digest } from '@sacty/contracts/digest';
import type { Check } from '@sacty/contracts/job';
import { StoreError, type Object as StoredObject } from '@sacty/contracts/store';
import type { Baseline, Candidate, Task, Verification, Version } from '@sacty/contracts/task';
import type { Delta, File } from '@sacty/contracts/worktree';
import { recordVerification } from '@sacty/domain/verification';

import { evidence } from '../src/evidence.js';
import { compareExamples, pairExamples } from '../src/records/examples.js';
import { describeRevision } from '../src/records/revised.js';
import { findTestEdits } from '../src/records/test-edits.js';
import { openTasks, type NewTask } from '../src/tasks.js';
import { memoryStore, newTask } from './support.js';

const image = `sha256:${'a'.repeat(64)}`;
const event = { kind: 'changed', detail: '' };

function file(text: string): File {
  return { data: Buffer.from(text).toString('base64') };
}

function check(output: string, exit = 0): Check {
  return { command: ['node', 'check.mjs'], exit, output, truncated: false, duration_ms: 1 };
}

function candidateOf(id: string, version: Version, changes: Partial<Candidate> = {}): Candidate {
  const paths = Object.keys(version.delta).sort();
  return { id, digest: digest(version), paths, added: 1, deleted: 0, summary: '', ...changes };
}

/** Summarizes checks as the engine does, with their original. */
function verify(
  id: string,
  revision: number,
  candidate: Candidate,
  checks: Check[],
): [Verification, StoredObject] {
  const spec = { id, image, stage: 'verify', ttl_seconds: 60 } as const;
  const active = {
    spec,
    digest: candidate.digest,
    started: 1,
    deadline: 2,
    created: true,
    confirmed: true,
    dispatched: true,
  };
  const task: Task = { ...newTask({ candidate, active }), revision: revision - 1, created: 1, updated: 1 };
  const { verification } = recordVerification(task, checks, undefined);
  return [verification, evidence(`checks/${id}`, { digest: candidate.digest, checks })];
}

function verifiedBy(candidate: Candidate, checks: Check[]): Partial<NewTask> {
  return { candidate, checks, checked: candidate.digest, check_seal: digest(checks) };
}

async function stored(changes: Partial<NewTask>, objects: StoredObject[]) {
  const store = memoryStore();
  const tasks = openTasks(store);
  const { task } = await tasks.create({ key: 'key', input_hash: 'hash' }, newTask(changes), { event, objects });
  /** The same task with a summary that no longer fits its evidence. */
  const altered = (edit: (task: Task) => void): Task => {
    const copy = structuredClone(task);
    edit(copy);
    return copy;
  };
  const failing = {
    tasks: openTasks({
      ...store,
      object: async () => {
        throw new StoreError('database');
      },
    }),
  };
  return { store, deps: { tasks }, task, altered, failing };
}

function printed(json: string): Check {
  return check(`KOUBA_EXAMPLES_V1 ${json}`);
}

test('examples are paired only if both versions answer the same inputs', () => {
  const before = printed('[["満員","満席"],["予約なし",""]]');
  assert.deepEqual(pairExamples(before, printed('[["予約なし","未定"],["満員","満席"]]\n')), [
    { input: '予約なし', before: '', after: '未定' },
    { input: '満員', before: '満席', after: '満席' },
  ]);
  const incomplete = [
    '[["満員","a"]]',
    '[["満員","a"],["予約あり","b"]]',
    '[["満員","a"],["満員","b"]]',
    '[["満員","a"],["予約なし",null]]',
    '[["満員","a"],["予約なし",1]]',
    '[["満員","a"],["予約なし"]]',
    '[["満員","a"],["予約なし","b"]] {}',
    '[]',
    'null',
  ];
  for (const json of incomplete) assert.equal(pairExamples(before, printed(json)), undefined, json);
  assert.equal(pairExamples(before, undefined), undefined);
});

test('an unreadable or failed output is never compared', () => {
  const valid = printed('[["x","ok"]]');
  assert.equal(pairExamples(valid, valid)?.length, 1);
  const outputs = [
    '[["x","\\u001b"]]',
    '[["x","\\u202e"]]',
    '[["x","\\ud800"]]',
    '[["x","\ufffd"]]',
    '[["x ","ok"]]',
  ];
  const broken = [
    ...outputs.map((json) => printed(json)),
    { ...valid, truncated: true },
    { ...valid, exit: 1 },
    { ...valid, output: `別の出力\n${valid.output}` },
    { ...valid, command: ['node', 'other.mjs'] },
  ];
  for (const other of broken) {
    assert.equal(pairExamples(valid, other), undefined, other.output);
    assert.equal(pairExamples(other, valid), undefined, other.output);
  }
});

async function comparedTask() {
  const version = { delta: { 'src/stock.ts': file('0') }, patch: '' };
  const candidate = candidateOf('edit', version);
  const checks = [printed('[["空","0"]]')];
  const [verification, original] = verify('verify', 2, candidate, checks);
  const baseline: Baseline = { owner: 'task', key: 'k', checks: [printed('[["空","-1"]]')], passed: true };
  const environment = {
    name: 'node',
    image,
    reason: '',
    survey: { commit: 'c0ffee', files: 1, bytes: 1, tests: 0 },
    initial: { reference: 'node', id: image },
    resolved: { reference: 'node', id: image },
    baseline,
  };
  return stored({ ...verifiedBy(candidate, checks), environment, verifications: [verification] }, [
    original,
    evidence('baseline/k', baseline),
  ]);
}

test('a comparison shows both results of the same check', async () => {
  const { deps, task } = await comparedTask();
  assert.deepEqual(await compareExamples(deps, task), [
    { check: 1, rows: [{ input: '空', before: '-1', after: '0' }] },
  ]);
});

test('a comparison that cannot be confirmed is announced without results', async () => {
  const { deps, altered, failing, task } = await comparedTask();
  const edits: ((task: Task) => void)[] = [
    ({ environment }) => delete environment?.initial,
    ({ environment }) => (environment!.resolved!.id = 'tag'),
    ({ environment }) => (environment!.survey.commit = 'another'),
    ({ environment }) => (environment!.baseline!.owner = 'missing'),
    ({ environment }) => (environment!.baseline!.checks = [printed('[["空","0"]]')]),
    ({ verifications }) => (verifications![0].image = 'another'),
    ({ verifications }) => (verifications![0].candidate_id = 'another'),
    ({ verifications }) => (verifications![0].check_order = [-1]),
    ({ verifications }) => (verifications![0].id = 'missing'),
  ];
  for (const edit of edits) {
    assert.deepEqual(await compareExamples(deps, altered(edit)), [{ check: 1 }], String(edit));
  }
  await assert.rejects(compareExamples(failing, task), { code: 'database' });
});

test('without announced examples or a verified version there is no comparison', async () => {
  const { deps, altered } = await comparedTask();
  const edits: ((task: Task) => void)[] = [
    ({ environment }) => (environment!.baseline!.checks = [check('ok')]),
    ({ environment }) => (environment!.baseline!.passed = false),
    (task) => delete task.check_seal,
    (task) => delete task.candidate,
  ];
  for (const edit of edits) assert.deepEqual(await compareExamples(deps, altered(edit)), [], String(edit));
});

async function revisedTask(before: Delta, now: Delta, changes: Partial<NewTask> = {}) {
  const versions = { old: { delta: before, patch: '' }, new: { delta: now, patch: '' } };
  const candidate = candidateOf('new', versions.new);
  const sent = { revision: 5, candidate_id: 'old', digest: digest(versions.old) };
  return stored({ state: 'ready', candidate, sent_back: [sent], ...changes }, [
    evidence('version/old', versions.old),
    evidence('version/new', versions.new),
  ]);
}

test('a revision is related to the version that a person sent back', async () => {
  const before = { a: file('1'), b: file('1'), c: null, d: { ...file('1'), executable: false } };
  const { deps, task } = await revisedTask(before, { a: file('2'), c: null, d: file('1'), e: file('1') });
  assert.deepEqual(await describeRevision(deps, task), {
    summary:
      '修正依頼（r5）時の版から変わったファイル 2 件、差分から外れたファイル 1 件。今の版の検証結果はありません。',
    facts: { revision: 5, comparison: 'different', checks: 'none' },
    changed: ['a', 'e'],
    dropped: ['b'],
  });
});

test('the facts of a revision tell whether the checks ran after the request', async () => {
  const { deps, task, altered } = await revisedTask({ a: file('1') }, { a: file('2') });
  const { candidate } = task;
  assert.ok(candidate);
  const cases = [
    [6, 'renewed', '依頼後に検証を実行しました。'],
    [5, 'kept', '再検証はせず、依頼前の検証結果を使っています。'],
  ] as const;
  for (const [revision, checks, note] of cases) {
    const passed = [check('ok')];
    const [verification] = verify('verify', revision, candidate, passed);
    const verified = altered((next) => Object.assign(next, { checks: passed, verifications: [verification] }));
    const revised = await describeRevision(deps, verified);
    assert.deepEqual(revised?.facts, { revision: 5, comparison: 'different', checks });
    assert.ok(revised?.summary.endsWith(note), note);
  }
});

test('an unchanged or restored version is named as such', async () => {
  const { deps, task, altered } = await revisedTask({ a: file('1') }, { a: file('2') });
  const { candidate } = task;
  assert.ok(candidate);
  const same = altered(({ sent_back }) => (sent_back![0].digest = candidate.digest));
  const unchanged = await describeRevision(deps, same);
  assert.match(unchanged?.summary ?? '', /と同じ内容です/);
  assert.equal(unchanged?.changed, undefined);
  assert.deepEqual(unchanged?.facts, { revision: 5, comparison: 'same', checks: 'none' });

  const again = altered(({ sent_back }) =>
    sent_back!.unshift({ revision: 3, candidate_id: 'first', digest: candidate.digest }),
  );
  const restored = await describeRevision(deps, again);
  assert.match(restored?.summary ?? '', /以前の修正依頼（r3）時の版と同じ内容/);
  assert.deepEqual(restored?.facts, { revision: 5, comparison: 'different', restored: 3, checks: 'none' });
});

test('a revision without its originals claims no difference', async () => {
  const { deps, store, task, altered, failing } = await revisedTask({ a: file('1') }, { a: file('2') });
  const paths = altered(({ candidate }) => (candidate!.paths = ['a', 'b']));
  store.contents.set('task/version/old', Buffer.from('{}'));
  for (const unknown of [paths, task]) {
    const revised = await describeRevision(deps, unknown);
    assert.match(revised?.summary ?? '', /確認できないため/);
    assert.deepEqual(revised?.facts, { revision: 5, comparison: 'unknown' });
    assert.equal(revised?.changed, undefined);
  }
  await assert.rejects(describeRevision(failing, task), { code: 'database' });
  assert.equal(
    await describeRevision(
      deps,
      altered((next) => (next.state = 'running')),
    ),
    undefined,
  );
  assert.equal(
    await describeRevision(
      deps,
      altered((next) => delete next.sent_back),
    ),
    undefined,
  );
});

test('a removed line of a test is linked to the failure that printed it', async () => {
  const name = 'src/view.test.ts';
  const first = { delta: { 'src/view.ts': file('1') }, patch: '' };
  const patch = `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1,2 +1,2 @@\n before\n-old\n+new\n`;
  const second = { delta: { 'src/view.ts': file('1'), [name]: file('new') }, patch };
  const candidate = candidateOf('second', second, { deleted: 1, test_indices: [0] });
  const failed = [check(` ❯ ${name}:2:4\n ❯ ${name}:1:3\n ❯ lib/${name}:2:3\n`, 1)];
  const passed = [check('ok')];
  const [before, failure] = verify('v1', 3, candidateOf('first', first), failed);
  const [now, success] = verify('v2', 6, candidate, passed);
  const { deps, store, task, altered, failing } = await stored(
    { ...verifiedBy(candidate, passed), verifications: [before, now] },
    [evidence('version/first', first), evidence('version/second', second), failure, success],
  );

  assert.deepEqual(await findTestEdits(deps, task), [{ file: name, line: 2, ref: 'check-3-1' }]);
  const note = { revision: 7, ref: 'check-3-1', mode: 'withdraw', reason: '誤った検査' } as const;
  assert.deepEqual(
    await findTestEdits(
      deps,
      altered((next) => (next.feedback = [note])),
    ),
    [],
  );
  await assert.rejects(findTestEdits(failing, task), { code: 'database' });
  store.contents.delete('task/version/first');
  assert.deepEqual(await findTestEdits(deps, task), []);
});
