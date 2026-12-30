import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Files } from '@sacty/contracts/worktree';

import { CheckLog, windowSize } from '../../src/checks/log.js';
import { reportedTests, retainDiagnostics } from '../../src/checks/suite.js';
import { textFile } from './support.js';

function tree(...names: string[]): Files {
  return Object.fromEntries(names.map((name) => [name, textFile('')]));
}

const files = tree('src/a.test.ts', 'src/説明 more.test.ts');
const report = [
  ' ✓ ./src/説明 more.test.ts (3 tests) 25ms\r',
  ' ✓ src/a.test.ts (1 test) 0ms',
  ' Test Files  2 passed (2)\r',
  '',
].join('\n');

test('lists the files only if all of them are known', () => {
  assert.deepEqual(reportedTests(report, files), {
    count: 2,
    files: ['src/a.test.ts', 'src/説明 more.test.ts'],
  });
  assert.deepEqual(reportedTests(report), { count: 2 });
  for (const partial of [
    report.replace('src/a.test.ts', 'src/outside.test.ts'),
    report.replace('src/a.test.ts', 'src/説明 more.test.ts'),
    report.replace('src/a.test.ts', 'toString'),
    report.replace('✓ ./src', '× ./src'),
  ]) {
    assert.deepEqual(reportedTests(partial, files), { count: 2 });
  }
});

test('an ambiguous summary has no counts, and no summary no selection', () => {
  for (const output of [
    report + report,
    'Test Files  not reported',
    report.replace('2 passed', '1 passed'),
    report.replace('2 passed', '1 failed | 1 passed'),
    ' Test Files  20001 passed (20001)',
  ]) {
    assert.deepEqual(reportedTests(output, files), { count: 0 });
  }
  assert.equal(reportedTests('ok\n', files), undefined);
});

test('counts skipped files separately', () => {
  const output = [
    ' ↓ skip.test.ts (1 test | 1 skipped)',
    ' ✓ some.test.ts (2 tests | 1 skipped) 1ms',
    ' Test Files  1 passed | 1 skipped (2)',
  ].join('\n');
  const known = tree('skip.test.ts', 'some.test.ts');
  assert.deepEqual(reportedTests(output, known), { count: 1, skipped: 1, files: ['some.test.ts'] });
  assert.deepEqual(reportedTests(' Test Files  1 skipped (1)', known), { count: 0, skipped: 1 });
});

test('a list too large for a check is reduced to its count', () => {
  const names = Array.from({ length: 600 }, (_, i) => `${'x'.repeat(220)}-${i}.test.ts`);
  const lines = names.map((name) => ` ✓ ${name} (1 test) 1ms`);
  const output = [...lines, ' Test Files  600 passed (600)'].join('\n');
  assert.deepEqual(reportedTests(output, tree(...names)), { count: 600 });
});

test('a long run of spaces does not stall the search', () => {
  const output = `✓${' '.repeat(500_000)}\n Test Files  1 passed (1)\n`;
  assert.deepEqual(reportedTests(output, files), { count: 1 });
});

function original(text: string): string {
  const log = new CheckLog();
  log.write(Buffer.from(text));
  return log.text();
}

function progress(from: number, to: number): string {
  let lines = '';
  for (let i = from; i < to; i++) {
    lines += ` ✓ path/check-${String(i).padStart(3, '0')}.test.ts (2 tests) 3ms\n`;
  }
  return lines;
}

test('diagnostics replace the progress around them', () => {
  const diagnostics = [
    'start of diagnostic',
    ' ✓ empty.test.ts (0 tests) 1ms',
    ' ✓ partial.test.ts (3 tests | 1 skipped) 1ms',
    ' ✓ proof.test.ts (1 test) 1ms — retry: 必須検査は未実施',
    '\u001b[33mWARNING\u001b[0m: プレビューに失敗',
  ];
  const long = `${'詳細'.repeat(4_000)}\nend of diagnostic\n`;
  const text = [
    `${'H'.repeat(2_800)}\n`,
    progress(0, 150),
    `${diagnostics.join('\n')}\n`,
    long,
    progress(150, 300),
    'T'.repeat(3_600),
  ].join('');
  const compact = retainDiagnostics(Buffer.from(text), original(text));
  assert.ok(Buffer.byteLength(compact) <= windowSize);
  assert.equal(compact.split('合格150行省略').length, 3);
  // The details alone exceed the window, which stays visible.
  assert.ok(compact.includes('\n…\n'));
  for (const line of [...diagnostics, 'end of diagnostic']) {
    assert.ok(!original(text).includes(line), line);
    assert.ok(compact.includes(line), line);
  }
});

test('the original stays if only progress is missing from it', () => {
  const text = `START\n${progress(0, 400)} Test Files  400 passed (400)\n`;
  assert.equal(retainDiagnostics(Buffer.from(text), original(text)), original(text));
});
