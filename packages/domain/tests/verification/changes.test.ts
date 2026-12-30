import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Check } from '@sacty/contracts/job';
import type { Reports } from '@sacty/contracts/policy';
import type { Preparation, Task } from '@sacty/contracts/task';

import { bindObservation, observerLenses, readyForDecision } from '../../src/policy.js';
import { checkNotes, testChanges, verificationReport } from '../../src/verification.js';
import { candidate, check, failure, listed, newTask } from './support.js';

function prepared(checks: Check[], passed = true): Preparation {
  return {
    name: 'node',
    image: 'worker',
    reason: '依頼時の指定',
    survey: { commit: 'b0', files: 1, bytes: 1, tests: 1 },
    baseline: { owner: 'task', key: 'k', checks, passed },
  };
}

function changed(paths: string[], indices: number[], base?: Check[]): Task {
  return newTask({
    candidate: candidate('v1', { paths, test_indices: indices }),
    environment: base === undefined ? undefined : prepared(base),
  });
}

const unlisted = '一覧を取得できない検証があり、そのファイル名は比較できません。';

test('equal numbers do not hide a test that no longer runs', () => {
  const task = changed([], [], [listed('s', 'a.test.ts', 'c.test.ts')]);
  const { detail, signals } = testChanges(task, [listed('s', 'b.test.ts', 'c.test.ts')]);
  assert.match(detail, /合格ファイル 2→2.*a\.test\.ts/);
  assert.deepEqual(
    signals.map(({ file, line }) => [file, line]),
    [['a.test.ts', 1]],
  );
  const same = testChanges(task, [listed('s', 'a.test.ts', 'c.test.ts')]);
  assert.deepEqual(same, { detail: '', signals: [] });
});

test('a loss names what is known about the same command', () => {
  const task = changed([], [], [listed('s', 'a', 'b')]);
  const skipped = check('s', { test_selection: { count: 0, skipped: 2 } });
  const cases: [checks: Check[], detail: string, file: string | undefined][] = [
    [
      [listed('s', 'b'), listed('new', 'a')],
      '検証 1 の合格ファイル 2→1、スキップ 0→0。今回の合格一覧にない 1 件（うち別の検証で合格 1 件） a',
      'a',
    ],
    [
      [skipped],
      '検証 1 の合格ファイル 2→0、スキップ 0→2。今回の合格一覧にない 2 件（うち別の検証で合格 0 件） a、b',
      'a',
    ],
    [
      [check('s', { test_selection: { count: 1 } })],
      `検証 1 の合格ファイル 2→1、スキップ 0→0。 ${unlisted}`,
      '検証記録',
    ],
    [[check('s', { test_selection: { count: 0 } })], unlisted, undefined],
  ];
  for (const [checks, detail, file] of cases) {
    const found = testChanges(task, checks);
    assert.equal(found.detail, detail);
    assert.equal(found.signals.at(0)?.file, file, detail);
  }
});

test('unrelated or unusable records are not compared', () => {
  const good = [listed('s', 'a', 'b')];
  const damaged = check('s', { test_selection: { count: 2, files: ['b', 'a'] } });
  const nothing = { detail: '', signals: [] };
  for (const now of [listed('other', 'a'), failure('s'), damaged]) {
    assert.deepEqual(testChanges(changed([], [], good), [now]), nothing, now.command.join(' '));
  }
  const now = [listed('s', 'c')];
  for (const base of [[failure('s')], [damaged]]) {
    assert.deepEqual(testChanges(changed([], [], base), now), nothing);
  }
  const failedBase = newTask({ candidate: candidate('v1'), environment: prepared(good, false) });
  assert.deepEqual(testChanges(failedBase, now), nothing);
  assert.deepEqual(testChanges(newTask({ environment: prepared(good) }), now), nothing);
});

test('a changed test outside every list is reported as a candidate only', () => {
  const task = changed(['a.ts', 'menu.test.ts', 'notice.test.ts'], [1, 2]);
  const known = testChanges(task, [listed('s', 'menu.test.ts'), check('tsc')]);
  assert.equal(known.signals.length, 1);
  assert.equal(known.signals[0].file, 'notice.test.ts');
  assert.match(known.detail, /候補 1 件。notice\.test\.ts$/);

  const unnamed = check('t', { test_selection: { count: 3 } });
  const partial = testChanges(task, [listed('s', 'menu.test.ts'), unnamed]);
  assert.match(partial.signals[0].fact, /不明/);

  const nothing = { detail: '', signals: [] };
  assert.deepEqual(testChanges(task, [listed('s', 'menu.test.ts', 'notice.test.ts')]), nothing);
  assert.deepEqual(testChanges(task, [check('tsc')]), nothing);
  assert.deepEqual(testChanges(task, [listed('s', 'menu.test.ts'), failure('t')]), nothing);
});

test('a damaged list of changed tests is not read as complete', () => {
  for (const index of [-1, 1]) {
    const task = changed(['a.test.ts'], [0, index]);
    const { detail, signals } = testChanges(task, [listed('s', 'b.test.ts')]);
    assert.match(detail, /記録が不正/);
    assert.deepEqual(signals, []);
    assert.equal(testChanges(task, [check('tsc')]).detail, '');
  }
});

test('a large change keeps a bounded explanation', () => {
  const paths = Array.from({ length: 20_000 }, (_, i) => `${i}/${'a'.repeat(200)}.test.ts`);
  const { detail, signals } = testChanges(changed(paths, [...paths.keys()]), [listed('s', 'b.test.ts')]);
  assert.equal(signals.length, 1);
  assert.match(detail, /候補 20000 件/);
  assert.match(detail, /（残り \d+ 件は省略。差分を確認してください）$/);
  assert.ok(Buffer.byteLength(detail) < 129 * 1024);
});

test('a loss and a new test need separate answers', () => {
  const task: Task = {
    ...changed(['new.test.ts', 'old.test.ts'], [0, 1], [listed('s', 'old.test.ts')]),
    checks: [listed('s', 'elsewhere.test.ts')],
  };
  const report = verificationReport(task);
  assert.ok(report);
  assert.deepEqual(
    Object.entries(report.signals).map(([ref, { file }]) => [ref, file]),
    [
      ['verification-1', 'old.test.ts'],
      ['verification-2', 'new.test.ts'],
    ],
  );
  const reports: Reports = Object.fromEntries(
    observerLenses().map((lens) => [lens, bindObservation({ summary: '確認した', signals: [] }, lens, 'v1')]),
  );
  assert.ok(readyForDecision({ ...reports, verification: report }, 'v1'));

  const amended = { ...task, amendments: [{ revision: 4, number: 1, before: '前', after: '後' }] };
  assert.notEqual(verificationReport(amended)?.digest, 'v1');
  assert.equal(verificationReport({ ...task, checks: [listed('s', 'new.test.ts', 'old.test.ts')] }), undefined);
});

test('the shortened fact never replaces the whole explanation', () => {
  const removed = Array.from({ length: 20 }, (_, i) => `${i + 10}-${'長'.repeat(55)}.test.ts`);
  const task = changed([], [], [listed('s', ...removed)]);
  const { detail, signals } = testChanges(task, [listed('s', 'new.test.ts')]);
  assert.equal([...signals[0].fact].length, 240);
  assert.ok(detail.includes(removed[19]));
});

test('skipped tests are compared with the last run of the same command', () => {
  const paths = ['src/vitest.config.mts', 'foo/package.json', 'README.md'];
  let task = newTask({ candidate: candidate('v1', { paths }) });
  const run = (output: string, order?: number[]): string[] => {
    const { notes, skip_counts } = checkNotes(task, [check('a', { output })], order);
    task = { ...task, skip_counts };
    assert.match(notes.at(-1) ?? '', /設定を 2 件/);
    return notes.slice(0, -1);
  };
  const totals = (tests: number, skipped: number): string => `ℹ tests ${tests}\nℹ skipped ${skipped}\n`;
  assert.deepEqual(run(totals(0, 0)), ['検証 1 の報告はテスト 0 件です。対象の指定を確認してください。']);
  assert.deepEqual(run(totals(5, 2)), ['検証 1 のスキップが 0 件から 2 件に増えました（全 5 件）。']);
  assert.deepEqual(run(totals(5, 1)), ['検証 1 で 5 件中 1 件がスキップされました。']);
  assert.deepEqual(run('some text tests 0'), []);
  assert.deepEqual(run(totals(5, 0)), []);
  // Another command at the same position has its own history.
  assert.deepEqual(run(totals(5, 3), [-1]), ['検証 1 で 5 件中 3 件がスキップされました。']);
  assert.deepEqual(task.skip_counts, { '0': 0, '-1': 3 });
});

test('a lost test is not repeated as a changed one', () => {
  const old = Array.from({ length: 80 }, (_, i) => `app/${String(i).padStart(2, '0')}.test.ts`);
  const task = changed([old[79], 'other.spec.js'], [0, 1], [listed('s', ...old)]);
  const checks = [listed('s', 'kept.test.ts')];
  const { detail, signals } = testChanges(task, checks);
  assert.equal(detail.split(old[79]).length, 2);
  assert.deepEqual(
    signals.map(({ file }) => file),
    [old[0], 'other.spec.js'],
  );
  const { notes } = checkNotes(task, checks, undefined);
  assert.equal(notes.length, 2);
  assert.match(notes[1], /other\.spec\.js/);
});
