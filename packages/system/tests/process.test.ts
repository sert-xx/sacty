import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspect } from 'node:util';

import { ProcessError, run } from '../src/process.js';
import type { OutputName, ProcessFailure, RunOptions, RunResult } from '../src/process.js';
import { gone, readPid } from './process/support.js';

function sh(script: string, options?: RunOptions): Promise<RunResult> {
  return run('sh', ['-c', script], options);
}

function because(reason: ProcessFailure): (error: unknown) => boolean {
  return (error) => error instanceof ProcessError && error.reason === reason;
}

test('returns both outputs and the exit code', async () => {
  const result = await sh('printf out; printf err >&2; exit 7');
  assert.equal(result.stdout.toString(), 'out');
  assert.equal(result.stderr.toString(), 'err');
  assert.equal(result.code, 7);
  assert.equal(result.truncated, undefined);
});

test('reports the end by a signal as a shell does', async () => {
  assert.equal((await sh('kill -KILL $$')).code, 137);
});

test('passes arguments, directory and environment unchanged', async (t) => {
  process.env['SACTY_TEST_OUTER'] = 'outer';
  t.after(() => {
    delete process.env['SACTY_TEST_OUTER'];
  });
  const script = 'printf "%s|%s|%s|%s" "$1" "$PWD" "$ONLY" "$SACTY_TEST_OUTER"';
  const args = ['-c', script, 'sh', '$(id) *'];
  const env = { PATH: process.env['PATH'], ONLY: 'set' };
  assert.equal((await run('sh', args, { cwd: '/', env })).stdout.toString(), '$(id) *|/|set|');
  assert.equal((await run('sh', args, { cwd: '/' })).stdout.toString(), '$(id) *|/||outer');
  const combined = await run('sh', args, { cwd: '/', env, combined: true });
  assert.equal(combined.stdout.toString(), '$(id) *|/|set|');
});

test('never waits for an input that nobody gives', async () => {
  const options = { timeoutMs: 10_000 };
  assert.equal((await run('cat', [], options)).stdout.length, 0);
  assert.equal((await run('cat', [], { ...options, input: '' })).stdout.length, 0);
  const terminal = await sh('if (: </dev/tty) 2>/dev/null; then echo terminal; fi', options);
  assert.equal(terminal.stdout.toString(), '');
});

test('passes on input, also to a command that ignores it', async () => {
  const input = Buffer.from([0, 255, 10, 128]);
  assert.deepEqual((await run('cat', [], { input })).stdout, input);
  assert.equal((await sh('exit 0', { input: Buffer.alloc(4 * 1024 * 1024) })).code, 0);
});

test('a failed start tells the cause but not the arguments', async () => {
  const fails = async (promise: Promise<RunResult>, code: string | undefined): Promise<void> => {
    await assert.rejects(promise, (error: unknown) => {
      assert.ok(error instanceof ProcessError);
      assert.equal(error.reason, 'start');
      assert.equal(error.code, code);
      assert.doesNotMatch(inspect(error), /private-value/);
      return true;
    });
  };
  await fails(run('sacty-missing-command', ['private-value']), 'ENOENT');
  await fails(run('sacty-missing-command', ['private-value'], { combined: true }), 'ENOENT');
  await fails(run('/', ['private-value']), 'EACCES');
  await fails(run('cat', ['private-value\0']), 'ERR_INVALID_ARG_VALUE');
});

test('too much output is an error unless the caller accepts a part', async () => {
  const script = 'printf 0123456789; exit 3';
  assert.equal((await sh(script, { maxBytes: 10 })).truncated, undefined);
  await assert.rejects(sh(script, { maxBytes: 9 }), because('output_limit'));
  await assert.rejects(sh('while :; do echo endless; done'), because('output_limit'));

  const result = await sh(script, { maxBytes: 9, overflow: 'truncate' });
  assert.equal(result.stdout.toString(), '012345678');
  assert.equal(result.code, 3);
  assert.equal(result.truncated, true);
  await assert.rejects(sh(script, { maxBytes: Number.NaN }), RangeError);
});

test('long diagnostics do not make a command fail', async () => {
  const result = await sh('printf "%100000s" x >&2; printf answer', { maxBytes: 100 });
  assert.equal(result.stdout.toString(), 'answer');
  assert.equal(result.stderr.length, 32 * 1024);
  assert.equal(result.truncated, undefined);
});

test('combined output keeps the order of a single log', async () => {
  const script = [
    "printf 'first\\n'",
    "printf 'second\\n' >&2",
    "printf 'third\\n'",
    "printf 'fourth\\n' >/dev/stderr",
    'exit 4',
  ].join('; ');
  const result = await sh(script, { combined: true });
  assert.equal(result.stdout.toString(), 'first\nsecond\nthird\nfourth\n');
  assert.equal(result.stderr.length, 0);
  assert.equal(result.code, 4);
  assert.equal(result.truncated, undefined);
});

test('combined output is complete every time, also after a silence', async () => {
  const script = 'echo out; sleep 0.1; echo err >&2; sleep 0.1';
  const running = Array.from({ length: 20 }, () => sh(script, { combined: true }));
  for (const result of await Promise.all(running)) {
    assert.equal(result.stdout.toString(), 'out\nerr\n');
    assert.equal(result.code, 0);
    assert.equal(result.truncated, undefined);
  }
});

test('combined output that never ends does not hold the caller', async () => {
  const endless = 'while :; do echo endless; done';
  await assert.rejects(sh(endless, { combined: true }), because('output_limit'));
  const options: RunOptions = { combined: true, overflow: 'truncate', timeoutMs: 500 };
  await assert.rejects(sh(endless, options), because('timeout'));

  let pid = 0;
  const onOutput = (chunk: Buffer): void => {
    pid = readPid(chunk);
  };
  const held = sh('sleep 30 & echo $!; exit 0', { combined: true, onOutput });
  await assert.rejects(held, because('incomplete_output'));
  assert.equal(await gone(pid), true);
});

test('a caller can follow output beyond the limit', async () => {
  let size = 0;
  let last = '';
  const onOutput = (chunk: Buffer): void => {
    size += chunk.length;
    last = (last + chunk.toString()).slice(-4);
  };
  const options: RunOptions = { combined: true, maxBytes: 5, overflow: 'truncate', onOutput };
  const result = await sh('printf START; printf "%300000s" last >&2', options);
  assert.equal(result.stdout.toString(), 'START');
  assert.equal(size, 300_005);
  assert.equal(last, 'last');
});

test('output that is only passed on is not kept and has no limit', async () => {
  let size = 0;
  const onOutput = (chunk: Buffer, name: OutputName): void => {
    if (name === 'stdout') size += chunk.length;
  };
  const options: RunOptions = { discard: true, maxBytes: 5, onOutput };
  const result = await sh('printf "%300000s" x; printf err >&2; exit 3', options);
  assert.equal(size, 300_000);
  assert.equal(result.stdout.length, 0);
  assert.equal(result.stderr.toString(), 'err');
  assert.equal(result.code, 3);
  assert.equal(result.truncated, undefined);
  // The receiver has to learn that something may be missing.
  assert.equal((await sh('sleep 30 & exit 3', { discard: true })).truncated, true);
  await assert.rejects(sh('sleep 30 & exit 0', { discard: true }), because('incomplete_output'));
});

test('an error of the receiver stops the command', async () => {
  let pid = 0;
  const onOutput = (chunk: Buffer): void => {
    pid = readPid(chunk);
    throw new Error('receiver');
  };
  await assert.rejects(sh('echo $$; exec sleep 30', { onOutput }), /receiver/);
  assert.equal(await gone(pid), true);
});

test('a time limit also stops descendants that ignore the request to end', async () => {
  let output = '';
  const onOutput = (chunk: Buffer): void => {
    output += chunk.toString();
  };
  const script = 'trap "" TERM; sleep 30 & echo $!; wait';
  await assert.rejects(sh(script, { timeoutMs: 1_000, onOutput }), because('timeout'));
  assert.equal(await gone(readPid(output)), true);
});

test('an expired limit or an aborted signal starts nothing', async () => {
  const onOutput = (): void => assert.fail('started');
  await assert.rejects(sh('echo started', { timeoutMs: 0, onOutput }), because('timeout'));
  const signal = AbortSignal.abort();
  await assert.rejects(sh('echo started', { signal, onOutput }), because('cancelled'));
  await assert.rejects(sh('echo started', { signal, combined: true, onOutput }), because('cancelled'));
});

test('an abort stops the whole group and tells a time limit apart', async () => {
  const controller = new AbortController();
  let pid = 0;
  const onOutput = (chunk: Buffer): void => {
    pid = readPid(chunk);
    controller.abort();
  };
  const running = sh('sleep 30 & echo $!; wait', { signal: controller.signal, onOutput });
  await assert.rejects(running, because('cancelled'));
  assert.equal(await gone(pid), true);
  await assert.rejects(sh('sleep 30', { signal: AbortSignal.timeout(100) }), because('timeout'));
});

test('an interrupted command can clean up', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'sacty-process-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const controller = new AbortController();
  const onOutput = (): void => controller.abort();
  const script = 'trap "echo cleaned >result; exit 0" TERM; echo ready; while :; do sleep 0.05; done';
  await assert.rejects(sh(script, { cwd, signal: controller.signal, onOutput }), because('cancelled'));
  assert.equal(await readFile(join(cwd, 'result'), 'utf8'), 'cleaned\n');
});

test('a background process neither holds the caller nor stays', async () => {
  const { stdout, code } = await sh('sleep 30 >/dev/null 2>&1 & echo $!');
  assert.equal(code, 0);
  assert.equal(await gone(readPid(stdout)), true);
});

test('output held open by a background process is not a success', async () => {
  let pid = 0;
  const onOutput = (chunk: Buffer): void => {
    pid = readPid(chunk);
  };
  const [, failed] = await Promise.all([
    assert.rejects(sh('sleep 30 & echo $!; exit 0', { onOutput }), because('incomplete_output')),
    sh('sleep 30 & echo $!; exit 3'),
  ]);
  assert.equal(await gone(pid), true);
  assert.equal(failed.code, 3);
  assert.equal(failed.truncated, true);
  assert.equal(await gone(readPid(failed.stdout)), true);
});

test('commands end together with this process', async () => {
  const script = `
    import { run } from ${JSON.stringify(new URL('../src/process.ts', import.meta.url).href)};
    const onOutput = (chunk) => process.stdout.write(chunk, () => process.exit(5));
    await run('sh', ['-c', 'echo $$; exec sleep 30'], { onOutput });
  `;
  const args = ['--import', 'tsx', '--input-type=module', '--eval', script];
  const { stdout, stderr, code } = await run(process.execPath, args, { timeoutMs: 30_000 });
  assert.equal(code, 5, stderr.toString());
  assert.equal(await gone(readPid(stdout)), true);
});
