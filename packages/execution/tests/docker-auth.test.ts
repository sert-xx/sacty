import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Spec } from '@sacty/contracts/job';

import { withCredential } from '../src/credentials.js';
import { DockerBackend, createArgs } from '../src/docker.js';
import { fakeRunner, image, workspace } from './support.js';

const github: Spec = { ...workspace, remote: true };
const config = { kind: 'docker', workspace: 'task', image, network: 'workers' } as const;
const holder = 'a'.repeat(64);
const runtime = 'b'.repeat(64);
const rejected = {
  code: 125,
  stderr:
    'Error response from daemon: invalid mount config for type "volume": must not set ReadOnly mode when using anonymous volumes',
};
const missing = { code: 1, stderr: `No such container: sacty-v2-${workspace.runtime}` };

test('only an explicit anonymous read-only mount refusal uses a separate source', async () => {
  const mock = fakeRunner(({ args }) => {
    if (args.includes('create')) return rejected;
    if (args[1] === 'inspect') return args.at(-1) === holder ? { stdout: '1|volume|/auth|local' } : missing;
    if (args[1] === 'rm') return {};
    assert.equal(args[0], 'run');
    return { stdout: args.includes('--volumes-from') ? runtime : holder };
  });
  await new DockerBackend(config, mock.run).ensure(github);
  assert.deepEqual(
    mock.calls.map((c) => (c.args[0] === 'run' ? 'run' : c.args[1])),
    ['inspect', 'create', 'run', 'inspect', 'run', 'rm'],
  );
  const create = mock.calls[2]!.line;
  assert.match(create, /--rm .*--network none --read-only .*--cap-drop ALL/);
  assert.match(create, /type=volume,dst=\/auth,volume-nocopy,.*type=tmpfs/);
  assert.match(create, /--entrypoint \/bin\/sleep .* 45$/);
  const original = createArgs(config, github);
  const start = mock.calls[4]!.args;
  const at = original.indexOf('--mount');
  assert.deepEqual(start, [
    'run',
    '--detach',
    ...original.slice(2, at),
    '--volumes-from',
    holder + ':ro',
    ...original.slice(at + 2),
  ]);
  assert.deepEqual(mock.calls[5]!.args, ['container', 'rm', '-f', '-v', holder]);
  assert.ok(mock.calls.every((c) => c.program === 'docker' && c.input === undefined));
});

test('other creation failures and non-GitHub tasks never trigger another launch', async () => {
  for (const [spec, failure] of [
    [github, { code: 1, stderr: 'connection reset' }],
    [workspace, rejected],
  ] as const) {
    const mock = fakeRunner(({ args }) => (args[1] === 'create' ? failure : missing));
    await assert.rejects(new DockerBackend(config, mock.run).ensure(spec), { code: 'unavailable' });
    assert.deepEqual(
      mock.calls.map((c) => c.args[1]),
      ['inspect', 'create', 'inspect'],
    );
  }
});

test('a holder never shares unrelated volumes and is removed even after cancellation', async () => {
  for (const extra of [true, false]) {
    const controller = new AbortController();
    const mock = fakeRunner(({ args }) => {
      if (args[1] === 'create') return rejected;
      if (args[1] === 'inspect')
        return args.at(-1) === holder
          ? { stdout: extra ? '2|volume|/auth|localvolume|/data|local' : '1|volume|/auth|local' }
          : missing;
      if (args[1] === 'rm') return {};
      if (!args.includes('--volumes-from')) return { stdout: holder };
      controller.abort();
      return { code: 1, stderr: 'permission denied' };
    });
    await assert.rejects(new DockerBackend(config, mock.run).ensure(github, controller.signal), {
      code: extra ? 'configuration' : 'access',
    });
    assert.equal(
      mock.calls.some((c) => c.args.includes('--volumes-from')),
      !extra,
    );
    const last = mock.calls.at(-1)!;
    assert.deepEqual(last.args, ['container', 'rm', '-f', '-v', holder]);
    assert.ok(last.signal && !last.signal.aborted && last.signal !== controller.signal);
  }
});

test('a second client cannot borrow a credential while the volume source might still be present', async () => {
  for (const scenario of ['present', 'unknown', 'gone', 'invalid', 'expired', 'removing'] as const) {
    let waited = false;
    let removing = false;
    const mock = fakeRunner(({ args }) => {
      if (args[0] === 'context') return { stdout: 'unix:///tmp/docker.sock' };
      if (args[3] === 'inspect')
        return {
          stdout: `sha256:${runtime}|${'c'.repeat(64)}|false|local|${holder}:${scenario === 'invalid' ? 'rw' : 'ro'}`,
        };
      if (args[3] === 'wait') {
        assert.equal(args[4], holder);
        waited = true;
        return { code: scenario === 'removing' ? 0 : 1 };
      }
      if (args[3] === 'ls') {
        assert.deepEqual(args.slice(2), ['container', 'ls', '--all', '--quiet', '--filter', 'id=' + holder]);
        if (scenario === 'unknown') return { code: 1 };
        if (scenario === 'removing' && waited && !removing) {
          removing = true;
          return { stdout: holder };
        }
        return {
          stdout:
            scenario === 'present' || (['expired', 'removing'].includes(scenario) && !waited) ? holder : '',
        };
      }
      return {};
    });
    let used = false;
    const attempt = withCredential(mock.run, runtime, undefined, async () => {
      used = true;
    });
    const allowed = ['gone', 'expired', 'removing'].includes(scenario);
    if (allowed) await attempt;
    else await assert.rejects(attempt, { code: scenario === 'invalid' ? 'conflict' : 'unavailable' });
    assert.equal(used, allowed);
    assert.equal(waited, ['present', 'expired', 'removing'].includes(scenario));
    assert.equal(removing, scenario === 'removing');
    if (!used)
      assert.ok(
        mock.calls.every((c) => c.program === 'docker' && !c.args.includes('exec') && c.input === undefined),
      );
  }
});
