import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Task, Verification } from '@sacty/contracts/task';

import { failedTestLines, testEditRuns, testEdits } from '../../src/verification.js';
import { locations, removedLines } from '../../src/verification/edits.js';
import { candidate, check, failure, newTask, verify } from './support.js';

test('printed places keep their path and line', () => {
  const output = [
    ' ❯ src/view.test.ts:2:4',
    ' ❯ src/view.test.ts:2:4',
    '    at run (lib/view.js:10:3)',
    'view.ts:7 other.ts:8',
    'view.ts:0',
    '12:30',
    'text without a place',
  ].join('\n');
  assert.deepEqual(locations(output), [
    { file: 'src/view.test.ts', line: 2 },
    { file: 'src/view.test.ts', line: 2 },
    { file: 'lib/view.js', line: 10 },
    { file: 'view.ts', line: 7 },
    { file: 'other.ts', line: 8 },
    { file: '12', line: 30 },
  ]);
  assert.deepEqual(locations(''), []);
});

test('removed lines are numbered as they were before the patch', () => {
  const patch = [
    'diff --git a/a.test.ts b/a.test.ts',
    '--- a/a.test.ts',
    '+++ b/a.test.ts',
    '@@ -1,3 +1,4 @@',
    '+inserted',
    ' unchanged',
    '--- a/b.test.ts',
    '+changed',
    ' tail',
    '@@ -55 +56 @@',
    '-expect(previous)',
    '+expect(next)',
    'diff --git a/b.test.ts b/b.test.ts',
    '--- a/b.test.ts',
    '+++ b/b.test.ts',
    '@@ -2 +2 @@',
    '-no',
    '+yes',
    '',
  ].join('\n');
  assert.deepEqual(removedLines(patch), [
    { file: 'a.test.ts', line: 2 },
    { file: 'a.test.ts', line: 55 },
    { file: 'b.test.ts', line: 2 },
  ]);
});

const file = 'src/view.test.ts';
const patch = [
  `diff --git a/${file} b/${file}`,
  `--- a/${file}`,
  `+++ b/${file}`,
  '@@ -2 +2 @@',
  '-expect(field).toBeNull()',
  '+expect(field).not.toBeNull()',
  '',
].join('\n');
const log = ` ❯ ${file}:2:4\n ❯ ${file}:1:3\n ❯ lib/${file}:2:3\n ❯ src/view.ts:2:1\n`;
const failed = [failure('a'), failure('suite', log)];
const edited = candidate('v2', { paths: ['src/view.ts', file], test_indices: [1] });
const before = verify(newTask(), 'v1', failed);
const task = verify({ ...before, candidate: edited }, 'v2', [check('a'), check('suite')]);

test('an edited test is linked to the failure that printed its line', () => {
  const [run, ...others] = testEditRuns(task);
  assert.equal(run.revision, 1);
  assert.deepEqual(others, []);
  const lines = failedTestLines(task, run, failed);
  assert.deepEqual(lines, [
    { file, line: 2, ref: 'check-1-2' },
    { file, line: 1, ref: 'check-1-2' },
  ]);
  assert.deepEqual(testEdits([{ lines, delta: {} }], patch), [{ file, line: 2, ref: 'check-1-2' }]);
  // The line numbers of a file that had already been edited do not fit the base.
  assert.deepEqual(testEdits([{ lines, delta: { [file]: { data: '' } } }], patch), []);
  const newer = { lines: [{ file, line: 2, ref: 'check-9-1' }], delta: {} };
  assert.deepEqual(testEdits([newer, { lines, delta: {} }], patch), [{ file, line: 2, ref: 'check-9-1' }]);
});

test('a withdrawn log or another command explains no edit', () => {
  const [run] = testEditRuns(task);
  const feedback = [{ revision: 3, ref: 'check-1-2', mode: 'withdraw', reason: '別の原因' } as const];
  assert.deepEqual(failedTestLines({ ...task, feedback }, run, failed), []);
  assert.deepEqual(failedTestLines(task, run, [failed[0], failure('other', log)]), []);
  assert.deepEqual(failedTestLines(task, { ...run, check_order: [0, -1] }, failed), []);
});

test('only comparable failures of a verified version are searched', () => {
  const changeRun = (revision: number, change: Partial<Verification>): Task => ({
    ...task,
    verifications: task.verifications?.map((run) => (run.revision === revision ? { ...run, ...change } : run)),
  });
  const cases: [name: string, task: Task][] = [
    ['other image', changeRun(1, { image: 'other' })],
    ['other settings', changeRun(1, { pin_digest: 'other' })],
    ['same version', changeRun(1, { digest: 'v2' })],
    ['passed before', changeRun(1, { failed: undefined })],
    ['damaged record', changeRun(2, { record_digest: 'broken' })],
    ['no changed test', { ...task, candidate: { ...edited, test_indices: undefined } }],
    ['nothing removed', { ...task, candidate: { ...edited, deleted: 0 } }],
    ['not verified', { ...task, check_seal: undefined }],
  ];
  for (const [name, other] of cases) assert.deepEqual(testEditRuns(other), [], name);
});
