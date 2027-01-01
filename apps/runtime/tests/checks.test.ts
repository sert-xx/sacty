import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import type { Check, Request, Result } from '@sacty/contracts/job';
import type { Files } from '@sacty/contracts/worktree';
import { validateResult, validCheck } from '@sacty/domain/job';

import { verify } from '../src/checks.js';
import { CheckLog } from '../src/checks/log.js';
import { markEnvironment, prepareArea, shell, textFile, verification } from './checks/support.js';

async function start(
  t: TestContext,
  request: Request,
  signal?: AbortSignal,
  onProgress?: (passed: number) => void,
): Promise<Result> {
  const { dir, home } = await prepareArea(t, request.files);
  const result = await verify(request, dir, home, signal, onProgress);
  validateResult(result, 'verify');
  return result;
}

async function single(t: TestContext, script: string, files?: Files): Promise<Check> {
  const result = await start(t, verification([shell(script)], files && { files }));
  assert.equal(result.problem, undefined);
  assert.equal(result.checks?.length, 1);
  const [check] = result.checks ?? [];
  assert.ok(validCheck(check));
  return check;
}

test('runs on the given files without the environment of this process', async (t) => {
  markEnvironment(t);
  const checks = [
    shell('test -z "$SACTY_TEST_MARKER" && test "$(cat source.txt)" = fixture && touch built'),
    shell('test -f built; printf failed; exit 4'),
    shell('exit 0'),
  ];
  const result = await start(t, verification(checks));
  assert.deepEqual(
    result.checks?.map(({ exit, output }) => [exit, output]),
    [
      [0, ''],
      [4, 'failed'],
    ],
  );
});

test('announces the last check only while nothing has failed', async (t) => {
  const announced: number[] = [];
  const announce = (passed: number): void => {
    announced.push(passed);
  };
  const passing = verification([shell('exit 0'), shell('exit 0'), shell('exit 0')], { progress: true });
  await start(t, passing, undefined, announce);
  assert.deepEqual(announced, [2]);
  await start(t, { ...passing, progress: false }, undefined, announce);

  const checks = [shell('exit 1'), shell('exit 0'), shell('exit 2')];
  const failing = verification(checks, { progress: true, collect_failures: true });
  const all = await start(t, failing, undefined, announce);
  assert.deepEqual(
    all.checks?.map(({ exit }) => exit),
    [1, 0, 2],
  );
  assert.deepEqual(announced, [2]);
});

test('an inspection runs every check but keeps no output', async (t) => {
  const checks = [
    shell('echo private-output >&2; exit 1'),
    shell('echo private-output; echo " Test Files  1 passed (1)"'),
  ];
  const request = verification(checks);
  const result = await start(t, { ...request, input: { ...request.input, mode: 'inspect' } });
  assert.deepEqual(
    result.checks?.map(({ duration_ms: _, ...check }) => check),
    checks.map((command, i) => ({ command, exit: 1 - i, output: '', truncated: false })),
  );
});

test('a measurement is delegated', async (t) => {
  const request = verification([shell('cat')], { probe_input: '{}' });
  const result = await start(t, { ...request, input: { ...request.input, mode: 'measure' } });
  assert.equal(result.sample?.value, '{}');
});

test('a check without a usable answer is a problem', async (t) => {
  const code = async (command: string[], signal?: AbortSignal): Promise<string | undefined> => {
    const result = await start(t, verification([shell('exit 0'), command]), signal);
    assert.equal(result.checks, undefined);
    return result.problem?.code;
  };
  assert.equal(await code(['sacty-missing-command']), 'check_start');
  assert.equal(await code(shell('sleep 30 & exit 0')), 'check_io');
  assert.equal(await code(shell('sleep 30'), AbortSignal.timeout(500)), 'timeout');
  assert.equal(await code(shell('exit 0'), AbortSignal.abort()), 'process');
  assert.equal(await code(shell('echo other > source.txt')), 'workspace_changed');
  assert.equal(await code(shell('chmod +x source.txt')), 'workspace_changed');
  assert.equal(await code(shell('rm source.txt; exit 1')), 'workspace_changed');
});

test('files altered before the first check are noticed', async (t) => {
  const request = verification([shell('exit 0')]);
  const { dir, home } = await prepareArea(t, { 'source.txt': textFile('other') });
  assert.equal((await verify(request, dir, home)).problem?.code, 'workspace_changed');
});

test('records both streams as one log', async (t) => {
  const check = await single(t, `echo first; echo second >&2; echo third; exit 3`);
  assert.equal(check.output, 'first\nsecond\nthird');
  assert.equal(check.exit, 3);
  assert.equal(check.truncated, false);
});

test('a command ended by a signal is a failed check', async (t) => {
  const check = await single(t, 'echo before; kill -KILL $$');
  assert.equal(check.exit, 137);
  assert.equal(check.output, 'before');
});

test('a failed check stays a failure if its log ends early', async (t) => {
  const check = await single(t, 'echo before; sleep 30 & exit 3');
  assert.equal(check.exit, 3);
  assert.equal(check.output, 'before');
  assert.equal(check.truncated, true);
});

test('a long log keeps its first and last lines', async (t) => {
  const check = await single(t, `echo START; printf '%131072s' x; echo '最後の不一致' >&2; exit 7`);
  assert.equal(check.exit, 7);
  assert.equal(check.truncated, true);
  assert.ok(check.output.startsWith('START'));
  assert.ok(check.output.endsWith('最後の不一致'));
});

test('a very large log has only totals', async (t) => {
  const script = `i=0
    while [ "$i" -lt 150 ]; do printf '%04096d\\n' 0; printf '%04096d\\n' 1 >&2; i=$((i+1)); done
    printf ' ✓ a.test.ts (1 test) 1ms\\n Test Files  1 passed (1)\\n'`;
  const check = await single(t, script, { 'a.test.ts': textFile('') });
  assert.equal(check.truncated, true);
  assert.deepEqual(check.test_selection, { count: 1 });
});

test('a diagnostic in the middle of a long passing suite stays visible', async (t) => {
  const diagnostic = '帳票のプレビュー　照合済み';
  const footer = ' Test Files  240 passed (240)\r\n';
  const names = Array.from(
    { length: 240 },
    (_, i) => `src/sample/components/preview-${String(i).padStart(3, '0')}.test.ts`,
  );
  const lines = names.map((name, i) => `${i === 120 ? `${diagnostic}\r\n` : ''} ✓ ${name} (1 test) 12ms\r\n`);
  const report = `START\n${lines.join('')}${footer}`;
  const show = (text: string, exit = 0): Promise<Check> =>
    single(t, `cat report; exit ${exit}`, {
      ...Object.fromEntries(names.map((name) => [name, textFile('')])),
      report: textFile(text),
    });

  const check = await show(report);
  assert.equal(check.truncated, true);
  assert.deepEqual(check.test_selection, { count: 240, files: names });
  assert.ok(check.output.startsWith('START'));
  assert.ok(check.output.endsWith(footer.trim()));
  assert.ok(check.output.includes(diagnostic));
  assert.match(check.output, /合格[0-9]+行省略/);

  // Nothing is left out by judgment if the list of files is not certain.
  const uncertain: [string, number][] = [
    [report, 7],
    [report.replace('preview-000', 'unrecognized'), 0],
    [report + footer, 0],
  ];
  for (const [text, exit] of uncertain) {
    const log = new CheckLog();
    log.write(Buffer.from(text));
    assert.equal((await show(text, exit)).output, log.text());
    assert.ok(!log.text().includes(diagnostic));
  }
});
