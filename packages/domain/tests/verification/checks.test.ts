import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Check } from '@sacty/contracts/job';

import { failedChecks, failureFingerprint, testIndices } from '../../src/verification.js';
import { isTestConfig, isTestFile } from '../../src/verification/files.js';
import { check, failure } from './support.js';

const required = [
  ['run', 'a'],
  ['run', 'b'],
];

test('the failures are numbered by the registered commands', () => {
  const cases: [name: string, checks: Check[], collect: boolean, expected: number[]][] = [
    ['all passed', [check('a'), check('b')], false, []],
    ['all passed while collecting', [check('a'), check('b')], true, []],
    ['stopped at the first', [failure('a')], false, [1]],
    ['failed at the end', [check('a'), failure('b')], false, [2]],
    ['collected', [failure('a'), failure('b')], true, [1, 2]],
    ['collected with a success', [failure('a'), check('b')], true, [1]],
  ];
  for (const [name, checks, collect, expected] of cases) {
    assert.deepEqual(failedChecks(required, checks, collect), expected, name);
  }
});

test('a record that hides what happened to a command is rejected', () => {
  const cases: [name: string, checks: Check[], collect: boolean][] = [
    ['nothing ran', [], false],
    ['the rest never ran', [check('a')], false],
    ['the rest never ran while collecting', [failure('a')], true],
    ['ran on after a failure', [failure('a'), check('b')], false],
    ['more than registered', [check('a'), check('b'), check('c')], false],
    ['another order', [check('b'), check('a')], false],
    ['another argument', [check('a'), check('b', { command: ['run', 'b', '--force'] })], false],
    ['an impossible exit code', [check('a'), check('b', { exit: 256 })], false],
  ];
  for (const [name, checks, collect] of cases) {
    assert.throws(() => failedChecks(required, checks, collect), Error, name);
  }
});

test('only the times of a test runner are left out of a fingerprint', () => {
  const log = (time: string): string =>
    [
      `--- FAIL: TestSave/empty (${time}s)`,
      '    save_test.go:12: want 1.20s',
      `FAIL\tproject/app\t${time}s`,
      ` ❯ src/save.test.ts (2 tests)  ${time}ms`,
    ].join('\n');
  const base = failureFingerprint(failure('a', log('0.01')));
  assert.notEqual(base, '');
  assert.equal(failureFingerprint(failure('a', log('0.10'))), base);
  const windows = (time: string): string =>
    failureFingerprint(failure('a', log(time).replaceAll('\n', '\r\n')));
  assert.equal(windows('0.10'), windows('0.01'));
  for (const [before, after] of [
    ['1.20s', '1.40s'],
    ['empty', 'new'],
    [':12:', ':13:'],
    ['2 tests', '3 tests'],
  ]) {
    assert.notEqual(failureFingerprint(failure('a', log('0.10').replace(before, after))), base, before);
  }
  assert.notEqual(failureFingerprint(failure('b', log('0.01'))), base);
  assert.notEqual(failureFingerprint(failure('a', log('0.01'), { exit: 2 })), base);
});

test('a success, a clipped log and a silent failure cannot be compared', () => {
  assert.equal(failureFingerprint(check('a', { output: 'ok' })), '');
  assert.equal(failureFingerprint(failure('a', 'log', { truncated: true })), '');
  assert.equal(failureFingerprint(failure('a', ' \n\t')), '');
});

test('tests are recognized by name and leave out deleted files', () => {
  const paths = [
    'a.ts',
    'gone.test.ts',
    'menu.browser.test.ts',
    'other.spec.mjs',
    'test/notice.ts',
    'x.test.ts.map',
    'y.spec.jsx',
    'z.test.cts',
  ];
  assert.deepEqual(paths.filter(isTestFile), [
    'gone.test.ts',
    'menu.browser.test.ts',
    'other.spec.mjs',
    'y.spec.jsx',
    'z.test.cts',
  ]);
  const delta = Object.fromEntries(paths.map((name) => [name, name === 'gone.test.ts' ? null : { data: '' }]));
  assert.deepEqual(testIndices(paths, delta), [2, 3, 6, 7]);
  assert.deepEqual(testIndices(paths, {}), []);
});

test('settings of a test runner are recognized by their exact name', () => {
  const configs = ['src/vitest.config.mts', 'foo/package.json', 'go.mod', '.mocharc.yml'];
  const others = ['README.md', 'package.json.bak', 'my-package.json', 'vite.config.json'];
  assert.deepEqual([...configs, ...others].filter(isTestConfig), configs);
});
