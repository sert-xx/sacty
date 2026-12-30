import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Backend as BackendConfig } from '@sacty/contracts/config';
import type { Spec } from '@sacty/contracts/job';
import { networkNote } from '@sacty/domain/project';

import { createArgs, DockerBackend } from '../src/docker.js';
import { ExecutionError } from '../src/errors.js';
import { request } from './http/support.js';
import {
  attempt,
  attemptId,
  commit,
  fakeRunner,
  image,
  inputJson,
  runtimeId,
  token,
  workspace,
} from './support.js';

const single: BackendConfig = { kind: 'docker', image };
const shared: BackendConfig = { ...single, workspace: 'task' };
const container = 'c'.repeat(64);
const volume = 'd'.repeat(64);
const pinnedImage = `sha256:${'e'.repeat(64)}`;
const source = { commit, files: {} };
const manifest = { commit, entries: {} };

function inspected(
  spec: Spec,
  state: string,
  { id = container, owner = spec.runtime ?? spec.id } = {},
): string {
  const args =
    spec.runtime === undefined
      ? ['serve', spec.id, spec.stage, '90']
      : ['runtime', spec.runtime, spec.remote ? 'github' : 'local', '900'];
  const entrypoint = JSON.stringify(['/usr/local/bin/sacty-runtime']);
  return `${[id, owner, state, spec.image, entrypoint, JSON.stringify(args)].join('|')}\n`;
}

function missing(spec: Spec): { code: number; stderr: string } {
  return { code: 1, stderr: `Error: No such container: sacty-v2-${spec.runtime ?? spec.id}` };
}

test('a container is isolated and only gets the configured resources', () => {
  const line = createArgs(single, attempt).join(' ');
  for (const part of [
    '--pull=never',
    '--read-only',
    '--cap-drop ALL',
    '--security-opt no-new-privileges',
    '--user 1000:1000',
    '--log-driver none',
    '--memory 2048m',
    '--network none',
    `${image} serve ${attemptId} verify 90`,
  ]) {
    assert.ok(line.includes(part), part);
  }
  assert.doesNotMatch(line, /--rm|\/auth/);
  assert.ok(
    createArgs({ ...single, network: '' }, attempt)
      .join(' ')
      .includes('--network none'),
  );

  const remote = createArgs(
    { ...shared, network: 'workers', memory_mib: 4096 },
    { ...workspace, remote: true },
  );
  assert.match(remote.join(' '), /--memory 4096m .*--network workers --rm --mount .* runtime 2+ github 900$/);
  const mount = remote[remote.indexOf('--mount') + 1] ?? '';
  assert.match(mount, /^type=volume,dst=\/auth,volume-nocopy,readonly,/);
  assert.match(mount, /type=tmpfs/);
});

test('the record of the checks agrees with the network of their container', () => {
  for (const network of [undefined, '', 'none', 'workers']) {
    const containers: [BackendConfig, Spec][] = [
      [{ ...single, network }, attempt],
      [{ ...shared, network }, workspace],
    ];
    for (const [config, spec] of containers) {
      const offline = createArgs(config, spec).join(' ').includes('--network none');
      const recorded = networkNote(config).includes('ネットワークなし');
      assert.equal(recorded, offline, JSON.stringify(config));
    }
  }
});

test('ensure creates and starts a container once', async () => {
  let state: string | undefined;
  const { run, calls } = fakeRunner(({ args }) => {
    switch (args[1]) {
      case 'inspect':
        return state === undefined ? missing(attempt) : { stdout: inspected(attempt, state) };
      case 'create':
        state = 'created';
        return { stdout: `${container}\n` };
      default:
        state = 'running';
        return {};
    }
  });
  const backend = new DockerBackend(single, run);
  await backend.ensure(attempt);
  await backend.ensure(attempt);
  assert.deepEqual(
    calls.map(({ args }) => args[1]),
    ['inspect', 'create', 'start', 'inspect'],
  );
  assert.equal(calls[2]?.args.at(-1), container);
  assert.equal(backend.load, undefined);
});

test('ensure recovers a lost response but reports a missing image', async () => {
  let created = false;
  const lost = fakeRunner(({ args }) => {
    if (args[1] === 'create') {
      created = true;
      throw new ExecutionError('unavailable');
    }
    if (args[1] === 'start') return {};
    return created ? { stdout: inspected(attempt, 'created') } : missing(attempt);
  });
  await new DockerBackend(single, lost.run).ensure(attempt);
  assert.equal(lost.calls.at(-1)?.args[1], 'start');

  const absent = fakeRunner(({ args }) =>
    args[1] === 'create' ? { code: 125, stderr: `No such image: ${image} ${token}` } : missing(attempt),
  );
  await assert.rejects(new DockerBackend(single, absent.run).ensure(attempt), (error: unknown) => {
    assert.ok(error instanceof ExecutionError);
    assert.equal(error.code, 'image');
    assert.doesNotMatch(error.message, /synthetic/);
    return true;
  });
});

test('ensure never replaces an observed or a stopped environment', async () => {
  const gone = fakeRunner(() => missing(workspace));
  const observed = { ...workspace, instance: container };
  await assert.rejects(new DockerBackend(shared, gone.run).ensure(observed), { code: 'missing' });
  const stopped = fakeRunner(() => ({ stdout: inspected(workspace, 'exited') }));
  await assert.rejects(new DockerBackend(shared, stopped.run).ensure(workspace), /再利用できません/);
  assert.equal(gone.calls.length + stopped.calls.length, 2);
});

test('a container that differs in any way is never changed', async () => {
  const other = 'f'.repeat(64);
  const observed = { ...workspace, instance: container };
  for (const stdout of [
    inspected(workspace, 'running', { owner: attemptId }),
    inspected(workspace, 'running', { id: other }),
    inspected({ ...workspace, image: 'other' }, 'running'),
    inspected({ ...workspace, remote: true }, 'running'),
    'unexpected',
  ]) {
    const { run, calls } = fakeRunner(() => ({ stdout }));
    await assert.rejects(new DockerBackend(shared, run).remove(observed), { code: 'conflict' });
    assert.equal(calls.length, 1);
  }
});

test('remove uses the checked identity and accepts an absent container', async () => {
  const { run, calls } = fakeRunner(({ args }) =>
    args[1] === 'inspect'
      ? { stdout: inspected(workspace, 'running') }
      : { code: 1, stderr: `Error: No such container: ${container}` },
  );
  await new DockerBackend(shared, run).remove(workspace);
  assert.equal(calls[1]?.line, `docker container rm -f ${container}`);
  const absent = fakeRunner(() => missing(workspace));
  await new DockerBackend(shared, absent.run).remove(workspace);
  assert.equal(absent.calls.length, 1);
});

test('inspect reads the runtime and adds the identity of the container', async () => {
  const replies = [
    { code: 1, stderr: 'worker exchange unavailable' },
    { stdout: JSON.stringify({ status: { id: attemptId, phase: 'ready' } }) },
    { stdout: JSON.stringify({ status: { id: runtimeId, phase: 'ready' } }) },
    { stdout: JSON.stringify({ status: { id: attemptId, phase: 'ready' }, extra: 1 }) },
    { stdout: JSON.stringify({ error: 'conflict' }) },
    { stdout: JSON.stringify({ status: { id: attemptId, phase: 'running' } }) },
  ];
  let state = 'created';
  const { run, calls } = fakeRunner(({ args }) =>
    args[0] === 'exec' ? (replies.shift() ?? {}) : { stdout: inspected(workspace, state) },
  );
  const backend = new DockerBackend(shared, run);
  assert.deepEqual(await backend.inspect(workspace), { id: attemptId, phase: 'starting' });
  // The container runs, but its runtime does not answer yet.
  state = 'running';
  const starting = await backend.inspect(workspace);
  assert.deepEqual(starting, { id: attemptId, phase: 'starting', instance: container });
  const ready = await backend.inspect(workspace);
  assert.deepEqual(ready, { id: attemptId, phase: 'ready', instance: container });
  await assert.rejects(backend.inspect(workspace), { code: 'invalid' });
  await assert.rejects(backend.inspect(workspace), { code: 'invalid' });
  await assert.rejects(backend.inspect(workspace), { code: 'conflict' });
  const observed = { ...workspace, instance: container };
  const submitted = await backend.submit(observed, request(observed));
  assert.deepEqual(submitted, { id: attemptId, phase: 'running', instance: container });
  const exchange = calls.find(({ args }) => args[0] === 'exec');
  assert.ok(exchange);
  assert.equal(exchange.line, `docker exec -i ${container} /usr/local/bin/sacty-runtime runtime-exchange`);
  assert.deepEqual(inputJson(exchange), { runtime: runtimeId, attempt: attemptId });
});

test('memory exhaustion is only reported for the same container and owner', async () => {
  const observed = { ...workspace, instance: container };
  const line = `${container}|${runtimeId}`;
  for (const [stdout, code, oom] of [
    [`${line}\n`, 0, true],
    [`${line}\n`, 1, false],
    [line, 0, false],
    [`${container}|${attemptId}\n`, 0, false],
    [`${'f'.repeat(64)}|${runtimeId}\n`, 0, false],
    ['', 0, false],
  ] as const) {
    const { run } = fakeRunner(({ args }) => (args[0] === 'events' ? { stdout, code } : missing(workspace)));
    const status = await new DockerBackend(shared, run).inspect(observed);
    assert.deepEqual(status, { id: attemptId, phase: 'missing', ...(oom && { observed_reason: 'oom' }) });
  }
  const stopped = fakeRunner(({ line: call }) => ({
    stdout: call.includes('OOMKilled') ? 'true\n' : inspected(workspace, 'exited'),
  }));
  const status = await new DockerBackend(shared, stopped.run).inspect(workspace);
  assert.deepEqual(status, { id: attemptId, phase: 'lost', observed_reason: 'oom' });
});

test('an interrupted event stream still counts complete lines', async () => {
  for (const [end, reason] of [
    ['\n', 'oom'],
    ['', undefined],
  ] as const) {
    const interruption = new AbortController();
    const { run } = fakeRunner(({ args, onStdout }) => {
      if (args[0] !== 'events') return missing(workspace);
      onStdout?.(Buffer.from(`${container}|${runtimeId}${end}`));
      interruption.abort();
      throw new ExecutionError('unavailable');
    });
    const observed = { ...workspace, instance: container };
    const status = await new DockerBackend(shared, run).inspect(observed, interruption.signal);
    assert.equal(status.phase, 'missing');
    assert.equal(status.observed_reason, reason);
  }
});

test('a local source needs no credential', async () => {
  const { run, calls } = fakeRunner(({ args }) => ({
    stdout: args[0] === 'exec' ? JSON.stringify({ manifest }) : inspected(workspace, 'running'),
  }));
  const backend = new DockerBackend(shared, run);
  assert.ok(backend.load);
  assert.deepEqual(await backend.load(workspace, source), manifest);
  assert.equal(calls.length, 2);
  await assert.rejects(backend.load(workspace, { commit, github: 'test/example', files: null }), {
    code: 'invalid',
  });
});

test('the login is written offline, sealed after every outcome and never an argument', async (t) => {
  const configured = process.env['DOCKER_HOST'];
  delete process.env['DOCKER_HOST'];
  t.after(() => {
    if (configured !== undefined) process.env['DOCKER_HOST'] = configured;
  });
  const remote: Spec = { ...workspace, remote: true };
  const remoteSource = { commit, github: 'test/example', files: null };

  for (const [scenario, expected] of [
    ['success', undefined],
    ['replay', undefined],
    ['source failure', 'source'],
    ['prepare failure', 'access'],
    ['seal failure', 'access'],
    ['writable mount', 'conflict'],
    ['remote daemon', 'access'],
  ] as const) {
    const { run, calls } = fakeRunner(({ program, args, line }) => {
      assert.ok(!line.includes(token), scenario);
      if (program === 'gh') return { stdout: `${token}\n` };
      if (args[0] === 'context') {
        return { stdout: scenario === 'remote daemon' ? 'ssh://host' : 'unix:///tmp/docker.sock\n' };
      }
      if (args[0] !== '--host') return { stdout: inspected(remote, 'running') };
      if (args[3] === 'inspect') {
        return { stdout: `${pinnedImage}|${volume}|${scenario === 'writable mount'}|local\n` };
      }
      if (args.includes('test')) return { code: scenario === 'replay' ? 0 : 1 };
      if (args[2] === 'run') {
        const failing = args.at(-1)?.includes('readFileSync(0') ? 'prepare failure' : 'seal failure';
        return { code: scenario === failing ? 1 : 0 };
      }
      return { stdout: JSON.stringify(scenario === 'source failure' ? { error: 'source' } : { manifest }) };
    });
    const { load } = new DockerBackend(shared, run);
    assert.ok(load);
    const loaded = load(remote, remoteSource);
    if (expected === undefined) assert.deepEqual(await loaded, manifest, scenario);
    else await assert.rejects(loaded, { code: expected }, scenario);

    const writers = calls.filter(({ args }) => args[2] === 'run');
    const received = calls.filter(({ input }) => input === token);
    const refused = scenario === 'writable mount' || scenario === 'remote daemon';
    assert.equal(writers.length, refused ? 0 : scenario === 'replay' ? 1 : 2, scenario);
    assert.equal(received.length, refused || scenario === 'replay' ? 0 : 1, scenario);
    for (const { line } of writers) assert.match(line, /--network none .*--entrypoint node sha256:e{64} -e/);
    if (!refused) assert.ok(calls.at(-1)?.args.at(-1)?.includes('rmSync("/auth/hosts.yml"'), scenario);
  }
});
