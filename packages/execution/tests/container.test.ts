import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Backend as BackendConfig } from '@sacty/contracts/config';
import { digest, newId } from '@sacty/contracts/digest';
import type { Spec } from '@sacty/contracts/job';
import { describeFiles, name, owner, packDigest } from '@sacty/domain/job';

import { type Runner, systemRunner } from '../src/cli.js';
import { DockerBackend } from '../src/docker.js';
import { ExecutionError } from '../src/errors.js';
import { attemptLabel } from '../src/protocol.js';
import { another, lab, open, outcomes, text, verification } from './container-support.js';
import { commit, image } from './support.js';

const container = {
  skip: process.env.SACTY_TEST_DOCKER === '1' ? false : `set SACTY_TEST_DOCKER=1 after building ${image}`,
  timeout: 90_000,
};
const memory = {
  skip: process.env.SACTY_TEST_OOM === '1' ? false : `set SACTY_TEST_OOM=1 after building ${image}`,
  timeout: 60_000,
};

const single: BackendConfig = { kind: 'docker', image };
const shared: BackendConfig = { ...single, network: 'none', workspace: 'task' };
const files = { 'package.json': text('{}') };

const lookAround = `
const fs = require('node:fs');
const write = (path) => {
  try {
    fs.writeFileSync(path, '');
    return 'written';
  } catch (error) {
    return error.code;
  }
};
const status = fs.readFileSync('/proc/self/status', 'utf8').split('\\n');
const field = (name) => status.find((line) => line.startsWith(name + ':')).split(':')[1].trim();
const environments = fs.readdirSync('/proc').filter((name) => /^[0-9]+$/.test(name)).map((pid) => {
  try {
    return fs.readFileSync('/proc/' + pid + '/environ', 'utf8');
  } catch {
    return '';
  }
}).join('');
console.log(JSON.stringify({
  user: process.getuid(),
  home: write('/home/node/file'),
  capabilities: field('CapBnd'),
  noNewPrivileges: field('NoNewPrivs'),
  interfaces: Object.keys(require('node:os').networkInterfaces()),
  readable: environments.includes('PATH='),
  leaked: environments.includes('SACTY_HOST_ONLY'),
}));`;

// The attempts of one environment share /tmp, so a file there can signal another one.
const waiting = `
const fs = require('node:fs');
const waitFor = (path) => {
  const end = Date.now() + 20000;
  while (!fs.existsSync(path)) {
    if (Date.now() > end) process.exit(3);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
};`;

const leftovers = `
const fs = require('node:fs');
const names = fs.readdirSync('/proc').filter((name) => /^[0-9]+$/.test(name)).map((pid) => {
  try {
    return fs.readFileSync('/proc/' + pid + '/comm', 'utf8').trim();
  } catch {
    return '';
  }
});
console.log(names.filter((name) => name === 'sleep').length);`;

test('a check is cut off from the host, and only its exact owner can remove it', container, async (t) => {
  process.env.SACTY_HOST_ONLY = 'synthetic';
  t.after(() => delete process.env.SACTY_HOST_ONLY);
  const { backend, spec, until, finished } = lab(t, single);
  assert.equal((await backend.inspect(spec)).phase, 'missing');
  await backend.ensure(spec);
  await backend.ensure(spec);
  await until(spec, 'ready');
  await backend.submit(spec, verification(spec, [lookAround]));
  const result = await finished(spec);
  const [[exit, output] = [1, '']] = outcomes(result);
  assert.equal(exit, 0, output);
  assert.deepEqual(JSON.parse(output), {
    user: 1000,
    home: 'EROFS',
    capabilities: '0'.repeat(16),
    noNewPrivileges: '1',
    interfaces: ['lo'],
    readable: true,
    leaked: false,
  });

  await assert.rejects(backend.inspect({ ...spec, stage: 'implement' }), { code: 'conflict' });
  await assert.rejects(backend.remove({ ...spec, ttl_seconds: spec.ttl_seconds + 1 }), { code: 'conflict' });
  assert.deepEqual(await finished(spec), result);
  await backend.remove(spec);
  await backend.remove(spec);
  assert.equal((await backend.inspect(spec)).phase, 'missing');
});

test('another controller continues a running attempt after a lost response', container, async (t) => {
  const setting = lab(t, shared);
  const { observed, base } = await open(setting, files);
  const count = `require('node:fs').appendFileSync('/tmp/runs', 'x');`;
  const request = verification(observed, [count, `${waiting} waitFor('/tmp/release');`], {
    workspace: { digest: base },
    progress: true,
  });

  let delivered = false;
  const losing: Runner = async (program, args, options) => {
    const result = await systemRunner(program, args, options);
    if (args[0] !== 'exec') return result;
    delivered = result.code === 0;
    throw new ExecutionError('unavailable');
  };
  await assert.rejects(new DockerBackend(shared, losing).submit(observed, request), { code: 'unavailable' });
  assert.ok(delivered);

  const next = new DockerBackend(shared);
  let status = await next.inspect(observed);
  while (status.passed_checks !== 1) {
    assert.equal(status.phase, 'running');
    await sleep(100, undefined, { signal: t.signal });
    status = await next.inspect(observed);
  }
  assert.equal((await next.submit(observed, request)).phase, 'running');

  const release = another(observed);
  const finish = `
const fs = require('node:fs');
fs.writeFileSync('/tmp/release', '');
console.log(fs.readFileSync('/tmp/runs', 'utf8'));`;
  await next.submit(release, verification(release, [finish], { workspace: { digest: base } }));
  assert.deepEqual(outcomes(await setting.finished(release)), [[0, 'x']]);
  const result = await setting.finished(observed);
  assert.deepEqual(outcomes(result), [
    [0, ''],
    [0, ''],
  ]);
  assert.deepEqual((await next.submit(observed, request)).result, result);
});

test('attempts that run at the same time only see their own files', container, async (t) => {
  const setting = lab(t, shared);
  const { backend, finished } = setting;
  const { observed, base } = await open(setting, files);
  const program = `${waiting}
const [own, other] = process.argv.slice(1);
const meet = (place) => {
  fs.writeFileSync('/tmp/' + place + own, '');
  waitFor('/tmp/' + place + other);
};
meet('started-');
fs.writeFileSync('built-' + own, '');
fs.writeFileSync(process.env.HOME + '/' + own, '');
meet('written-');
const list = (path) => fs.readdirSync(path).sort();
console.log(JSON.stringify([fs.readFileSync('own.txt', 'utf8'), list('.'), list(process.env.HOME)]));`;
  const run = async (own: string, other: string): Promise<unknown> => {
    const spec = another(observed);
    const workspace = { digest: base, delta: { 'own.txt': text(own) } };
    const checks = [['node', '-e', program, own, other]];
    await backend.submit(spec, verification(spec, [], { workspace, checks }));
    const [[exit, output] = [1, '']] = outcomes(await finished(spec));
    assert.equal(exit, 0, output);
    return JSON.parse(output);
  };
  assert.deepEqual(await Promise.all([run('first', 'second'), run('second', 'first')]), [
    ['first', ['built-first', 'own.txt', 'package.json'], ['first']],
    ['second', ['built-second', 'own.txt', 'package.json'], ['second']],
  ]);
});

test('packed skills are loaded once and stay apart from the project', container, async (t) => {
  const { backend, spec, until, finished } = lab(t, shared);
  await backend.ensure(spec);
  const { instance } = await until(spec, 'ready');
  const observed: Spec = { ...spec, instance };
  const pack = {
    'skills/audit/SKILL.md': text('手順\n'),
    'skills/audit/scripts/count.mjs': { ...text('console.log(1);\n'), executable: true },
  };
  assert.ok(backend.load);
  const manifest = await backend.load(observed, { commit, files, pack });
  assert.equal(packDigest(manifest.pack), packDigest(describeFiles(pack)));
  assert.deepEqual(await backend.load(observed, { commit, files, pack }), manifest);
  await assert.rejects(backend.load(observed, { commit, files }), { code: 'conflict' });

  const list = `console.log(JSON.stringify(require('node:fs').readdirSync('.')));`;
  const workspace = { digest: digest(manifest) };
  await backend.submit(observed, verification(observed, [list], { workspace }));
  assert.deepEqual(outcomes(await finished(observed)), [[0, '["package.json"]']]);
});

test('an interrupted check leaves no process, and a detached one is reported', container, async (t) => {
  const setting = lab(t, shared);
  const { observed, base } = await open(setting, files);
  const run = async (program: string, seconds = 30) => {
    const spec = another(observed);
    const changes = { workspace: { digest: base }, timeout_seconds: seconds };
    await setting.backend.submit(spec, verification(spec, [program], changes));
    return setting.finished(spec);
  };
  const late = await run(`require('node:child_process').spawnSync('sleep', ['60']);`, 2);
  assert.equal(late.problem?.code, 'timeout');
  assert.deepEqual(outcomes(await run(leftovers)), [[0, '0']]);

  const options = `{ detached: true, stdio: 'ignore' }`;
  const detached = await run(`require('node:child_process').spawn('sleep', ['60'], ${options}).unref();`);
  assert.equal(detached.problem?.code, 'residual_process');
  assert.equal((await run(leftovers)).problem?.code, 'residual_process');
});

test('a killed environment is reported and never replaced', container, async (t) => {
  const setting = lab(t, shared);
  const { backend } = setting;
  const { observed, base } = await open(setting, files);
  const workspace = { digest: base };
  const request = verification(observed, [`${waiting} waitFor('/tmp/never');`], { workspace });
  assert.equal((await backend.submit(observed, request)).phase, 'running');
  const { code } = await systemRunner('docker', ['container', 'kill', observed.instance ?? '']);
  assert.equal(code, 0);
  await setting.until(observed, 'missing');
  await assert.rejects(backend.submit(observed, request), { code: 'missing' });
  await assert.rejects(backend.ensure(observed), { code: 'missing' });
  assert.equal((await backend.inspect(observed)).phase, 'missing');
});

test('an environment ends on its own when no controller returns', container, async (t) => {
  const { backend, spec } = lab(t, single, { ttl_seconds: 5 });
  await backend.ensure(spec);
  const { code } = await systemRunner('docker', ['container', 'wait', name(spec)], { signal: t.signal });
  assert.equal(code, 0);
  assert.deepEqual(await backend.inspect(spec), { id: spec.id, phase: 'lost' });
  await assert.rejects(backend.ensure(spec), { code: 'unavailable' });
});

test('a missing image is reported without a download or a leftover', container, async (t) => {
  const { backend, spec } = lab(t, { ...single, image: `sacty-v2-absent:${newId()}` });
  await assert.rejects(backend.ensure(spec), { code: 'image' });
  assert.equal((await backend.inspect(spec)).phase, 'missing');
});

// Keep the first process alive until Docker has recorded the observation.
// Otherwise automatic removal can race the OOM notification. Both cases end
// with the same signal: a kill by itself is not evidence of memory pressure.
for (const [title, exhaust] of [
  ['a kill alone does not imply memory exhaustion after removal', false],
  ['a recorded memory exhaustion is still visible after removal', true],
] as const) {
  test(title, exhaust ? memory : container, async (t) => {
    const spec: Spec = { id: newId(), runtime: newId(), image, stage: 'verify', ttl_seconds: 90 };
    const docker = (...args: string[]) => systemRunner('docker', ['container', ...args], { signal: t.signal });
    const label = `${attemptLabel}=${owner(spec)}`;
    t.after(async () => {
      const list = ['container', 'ls', '-aq', '--no-trunc', '--filter', `label=${label}`];
      const result = await systemRunner('docker', list);
      assert.equal(result.code, 0, result.stderr);
      const id = result.stdout.toString().trim();
      if (!id) return;
      assert.match(id, /^[0-9a-f]{64}$/);
      await systemRunner('docker', ['container', 'rm', '-f', id]);
    });
    const options = [
      ['--rm', '--pull=never', '--read-only'],
      ['--memory', '64m', '--memory-swap', '64m', '--pids-limit', '32'],
      ['--network', 'none', '--user', '1000:1000', '--cap-drop', 'ALL'],
      ['--security-opt', 'no-new-privileges', '--entrypoint', 'sleep'],
      ['--name', name(spec), '--label', label],
    ].flat();
    const created = await docker('create', ...options, image, '45');
    assert.equal(created.code, 0, created.stderr);
    const instance = created.stdout.toString().trim();
    assert.match(instance, /^[0-9a-f]{64}$/);
    const started = await docker('start', instance);
    assert.equal(started.code, 0, started.stderr);
    if (exhaust) {
      const program = 'process.exit(Buffer.alloc(96 * 1024 * 1024, 1)[0]);';
      const child = await docker('exec', instance, 'node', '-e', program);
      assert.equal(child.code, 137, child.stderr);
    }

    const state = () => docker('inspect', '--format', '{{.State.OOMKilled}}', instance);
    let observed = await state();
    while (exhaust && observed.code === 0 && observed.stdout.toString().trim() === 'false') {
      await sleep(100, undefined, { signal: t.signal });
      observed = await state();
    }
    assert.equal(observed.code, 0, `Docker did not record the expected state: ${observed.stderr}`);
    assert.equal(observed.stdout.toString().trim(), String(exhaust));

    const killed = await docker('kill', instance);
    assert.equal(killed.code, 0, killed.stderr);
    let removed = await state();
    while (removed.code === 0) {
      await sleep(100, undefined, { signal: t.signal });
      removed = await state();
    }
    assert.match(removed.stderr, /No such (container|object):/);

    const queries: number[] = [];
    const tracked: Runner = async (program, args, options) => {
      const result = await systemRunner(program, args, options);
      if (args[0] === 'events') queries.push(result.code);
      return result;
    };
    const status = await new DockerBackend(shared, tracked).inspect({ ...spec, instance });
    assert.deepEqual(queries, [0], 'Docker must complete the event query');
    assert.deepEqual(status, { id: spec.id, phase: 'missing', ...(exhaust && { observed_reason: 'oom' }) });
  });
}
