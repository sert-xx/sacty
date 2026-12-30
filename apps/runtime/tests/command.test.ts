import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { test } from 'node:test';

import { PublicationError, PublicationRejection } from '@sacty/contracts/backend';
import { canonicalJson } from '@sacty/contracts/json';

import { type CommandContext, runCommand } from '../src/command.js';
import { commit, creations, fixture, git, head, publication, token } from './github/support.js';
import { sample } from './prompt/requests.js';
import { ControlledRuns, directory, encoded, listening, success } from './server/support.js';

const request = sample('implement');
const root = '600 500 0:80 / / ro,relatime master:1 - overlay overlay rw\n';
const prepared = `${root}602 600 0:82 / /auth ro,nosuid master:2 - tmpfs tmpfs rw,size=1024k\n`;

interface Output {
  code: number;
  stdout: string;
  stderr: string;
}

async function invoke(args: string[], context: Partial<CommandContext>): Promise<Output> {
  const output = { stdout: '', stderr: '' };
  const collect = (name: keyof typeof output): Writable =>
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        output[name] += chunk.toString();
        done();
      },
    });
  const code = await runCommand(args, {
    path: '/nonexistent/socket',
    run: () => assert.fail('nothing to run'),
    fetchSnapshot: () => assert.fail('nothing to fetch'),
    publish: () => assert.fail('nothing to publish'),
    readMounts: () => assert.fail('only for a publication'),
    stopSignal: () => assert.fail('only for a server'),
    exitOnSignal: () => assert.fail('only for the helpers'),
    stdin: Readable.from([]),
    stdout: collect('stdout'),
    stderr: collect('stderr'),
    ...context,
  });
  return { code, ...output };
}

test('explains its use for anything but an exact command', async () => {
  const wrong = [
    [],
    ['unknown'],
    ['status', 'extra'],
    ['sources'],
    ['helpers'],
    ['helpers', '/unused/helpers.json', 'extra'],
    ['serve', request.id, 'implement'],
    ['runtime', request.id, 'elsewhere', '60'],
    ['github', ''],
    ['github', token],
    ['github', '--github-stdin=true'],
    ['github', '--github-stdin', token],
    ['github', '--github-stdin', '--github-stdin'],
    ['--github-stdin', 'github'],
  ];
  for (const args of wrong) {
    const { code, stdout, stderr } = await invoke(args, {});
    assert.equal(code, 2, args.join(' '));
    assert.equal(stdout, '');
    assert.match(stderr, /^usage: sacty-runtime .*\n$/);
    assert.ok(!stderr.includes(token));
  }
});

test('a publication only starts where the login can arrive as announced', async () => {
  const mounted = ['github'];
  const fromInput = ['github', '--github-stdin'];
  const cases = [
    { args: mounted, mounts: prepared, starts: true },
    { args: fromInput, mounts: root, starts: true },
    { args: mounted, mounts: root, starts: false },
    { args: mounted, mounts: prepared.replace('/auth ro', '/auth rw'), starts: false },
    { args: mounted, mounts: prepared.replace('- tmpfs', '- ext4'), starts: false },
    { args: fromInput, mounts: prepared, starts: false },
    { args: fromInput, mounts: prepared.replace('/auth ro', '/auth rw'), starts: false },
  ];
  for (const { args, mounts, starts } of cases) {
    let published = 0;
    const publish = async (): Promise<void> => {
      published++;
    };
    const output = await invoke(args, { publish, readMounts: async () => mounts });
    const stderr = starts ? '' : 'worker publication unavailable\n';
    assert.deepEqual(output, { code: starts ? 0 : 1, stdout: '', stderr }, `${args.join(' ')}\n${mounts}`);
    assert.equal(published, starts ? 1 : 0);
  }
});

test('a failed publication does not tell the reason', async () => {
  const fail = async (): Promise<never> => {
    throw new Error(token);
  };
  const failures: Partial<CommandContext>[] = [
    { readMounts: fail },
    { readMounts: async () => prepared, publish: fail },
  ];
  for (const context of failures) {
    const output = await invoke(['github'], context);
    assert.deepEqual(output, { code: 1, stdout: '', stderr: 'worker publication unavailable\n' });
  }
});

test('a proven outcome of a publication is told as nothing but its code', async () => {
  for (const code of Object.values(PublicationRejection)) {
    const publish = async (): Promise<never> => {
      throw new PublicationError(code, token);
    };
    const output = await invoke(['github'], { readMounts: async () => prepared, publish });
    const stdout = `{"error":"${code}"}\n`;
    assert.deepEqual(output, { code: 1, stdout, stderr: 'worker publication unavailable\n' });
  }
});

test('a client reports a missing server in the way the controller expects', async () => {
  for (const operation of ['status', 'start', 'runtime-exchange']) {
    const output = await invoke([operation], { stdin: encoded({ value: 'synthetic' }) });
    assert.deepEqual(output, { code: 1, stdout: '', stderr: 'worker exchange unavailable\n' });
  }
});

test('a server refuses invalid settings', async (t) => {
  const path = join(await directory(t), 'socket');
  const stopSignal = (): AbortSignal => new AbortController().signal;
  const wrong = [
    ['serve', 'short', 'implement', '60'],
    ['serve', request.id, 'other', '60'],
    ['serve', request.id, 'implement', '1e2'],
    ['runtime', request.id, 'local', '-60'],
  ];
  for (const args of wrong) {
    const output = await invoke(args, { path, stopSignal });
    assert.deepEqual(output, { code: 1, stdout: '', stderr: 'worker server unavailable\n' }, args.join(' '));
  }
});

test('separate commands start an attempt, read its result and end the server', async (t) => {
  const path = join(await directory(t), 'socket');
  const stop = new AbortController();
  t.after(() => stop.abort());
  const { run, calls } = new ControlledRuns();
  const served = invoke(['serve', request.id, 'implement', '60'], { path, run, stopSignal: () => stop.signal });
  await listening(path);

  const reply = (status: object): Output => ({
    code: 0,
    stdout: canonicalJson({ id: request.id, ...status }),
    stderr: '',
  });
  assert.deepEqual(await invoke(['status'], { path }), reply({ phase: 'ready' }));
  const started = await invoke(['start'], { path, stdin: encoded(request) });
  assert.deepEqual(started, reply({ phase: 'running' }));
  calls[0].finish(success);
  assert.deepEqual(await invoke(['status'], { path }), reply({ phase: 'finished', result: success }));
  stop.abort();
  assert.deepEqual(await served, { code: 0, stdout: '', stderr: '' });
});

function runProgram(args: string[], input = '') {
  const program = join(import.meta.dirname, '..', 'src', 'main.ts');
  return spawnSync(process.execPath, ['--import', 'tsx', program, ...args], {
    cwd: import.meta.dirname,
    input,
    encoding: 'utf8',
    timeout: 60_000,
  });
}

test('the program itself ends with the exit code of its command', () => {
  const { status, stdout, stderr } = runProgram(['unknown']);
  assert.equal(status, 2, stderr);
  assert.equal(stdout, '');
  assert.match(stderr, /^usage: /);
});

test('the program refuses a login that does not arrive as announced', async (t) => {
  const { remote, calls } = await fixture(t);
  const approved = await publication(commit(remote, 'main', [['100644', 'src/a', 'one\n']]));
  const wrong = [
    { args: ['github'], input: { ...approved, bootstrap: token } },
    { args: ['github', '--github-stdin'], input: approved },
  ];
  const before = await calls();
  for (const { args, input } of wrong) {
    const { status, stdout, stderr } = runProgram(args, JSON.stringify(input));
    assert.equal(status, 1, stderr);
    assert.equal(stdout, '');
    assert.match(stderr, /worker publication unavailable\n$/);
    assert.ok(!stderr.includes(token));
    assert.deepEqual(await calls(), before, args.join(' '));
  }
});

// The check of the mounts needs the process information of Linux.
const skip = !existsSync('/proc/self/mountinfo') || existsSync('/auth');

test('the program publishes a change once, even if it is repeated', { skip }, async (t) => {
  const { remote, calls } = await fixture(t);
  const approved = await publication(commit(remote, 'main', [['100644', 'src/a', 'one\n']]));
  const input = JSON.stringify({ ...approved, bootstrap: token });
  for (const attempt of ['first', 'repeated']) {
    const { status, stdout, stderr } = runProgram(['github', '--github-stdin'], input);
    assert.equal(status, 0, `${attempt}: ${stderr}`);
    assert.equal(stdout, `${git(remote, ['rev-parse', head])}\n`);
    assert.ok(!stderr.includes(token));
  }
  const ran = await calls();
  assert.equal(ran.filter((call) => call.includes(' push ')).length, 1);
  assert.equal(creations(ran).length, 1);
  assert.ok(ran.every((call) => !call.includes(token)));
});
