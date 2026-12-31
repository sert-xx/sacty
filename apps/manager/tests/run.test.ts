import assert from 'node:assert/strict';
import { once } from 'node:events';
import { access, lstat, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';

import type { Backend } from '@sacty/contracts/config';
import { HttpBackend } from '@sacty/execution/http';

import { parseArguments, usage } from '../src/arguments.js';
import { close, listen } from '../src/listener.js';
import { runManager } from '../src/run.js';
import { createManagerServer } from '../src/server.js';
import { config, directory, failure, image, publication, service, spec, target } from './support.js';

const docker: Backend = { kind: 'docker', workspace: 'task', image };
const cluster: Backend = {
  kind: 'kubernetes',
  workspace: 'task',
  image,
  namespace: 'workers',
  kube_context: 'example',
};
const loopback: Backend = { kind: 'manager', workspace: 'task', image, base_url: 'http://127.0.0.1:4782' };
const silent = { info: () => {}, warn: () => {} };

test('the arguments are those of the manager command', () => {
  assert.deepEqual(parseArguments(['-backend', 'local']), {
    config: 'sacty-v2.yaml',
    backend: 'local',
    as: 'manager',
    publish: false,
    healthPort: undefined,
    help: false,
  });
  const all = '-config /etc/a.yaml manager -backend cluster -as second -publish -health-port 4783';
  assert.deepEqual(parseArguments(all.split(' ')), {
    config: '/etc/a.yaml',
    backend: 'cluster',
    as: 'second',
    publish: true,
    healthPort: 4783,
    help: false,
  });
  assert.equal(parseArguments(['--backend=local']).backend, 'local');
  for (const args of ['-help', '--help', '-h', 'manager -h']) {
    assert.ok(parseArguments(args.split(' ')).help, args);
  }
  for (const args of [
    '-unknown',
    'serve',
    'manager manager',
    '-backend',
    '-health-port 80',
    '-health-port x',
  ]) {
    assert.throws(() => parseArguments(args.split(' ')), Error, args);
  }
  // The bridge is found from the help, also after a misplaced option.
  assert.throws(() => parseArguments(['-backend', 'local', 'bridge']), /-help/);
  assert.match(usage, /sacty-manager bridge -help/);
  assert.match(usage, /PR 方式は合格後に自動、以前の方式は差分の承認後/);
});

test('the managed backend and the endpoint must belong together', async (t) => {
  const socket = join(await directory(t), 'api.sock');
  const manager: Backend = { kind: 'manager', workspace: 'task', image, socket };
  const cases: [Record<string, Backend>, string][] = [
    [{ manager }, '-backend local'],
    [{ local: docker }, '-backend local'],
    [{ local: manager, manager }, '-backend local'],
    [{ local: { ...docker, image: 'worker:other' }, manager }, '-backend local'],
    [{ local: { kind: 'docker', image }, manager }, '-backend local'],
    [{ local: docker, manager: loopback }, '-backend local'],
    [{ local: docker, manager }, '-backend local -health-port 4783'],
    [{ local: docker, manager }, '-backend constructor'],
  ];
  for (const [backends, args] of cases) {
    const options = parseArguments(args.split(' '));
    const running = runManager(config({ backends }), options, AbortSignal.abort(), silent);
    await assert.rejects(running, Error, JSON.stringify(backends));
  }
  await assert.rejects(lstat(socket), { code: 'ENOENT' });
});

test('the manager serves its socket until it is stopped', async (t) => {
  const socket = join(await directory(t), 'manager', 'api.sock');
  const manager: Backend = { kind: 'manager', workspace: 'task', image, socket };
  const settings = config({ backends: { local: docker, manager } });
  const stop = new AbortController();
  const ready = Promise.withResolvers<string>();
  const running = runManager(settings, parseArguments(['-backend', 'local']), stop.signal, {
    ...silent,
    info: ready.resolve,
  });
  assert.equal(await Promise.race([ready.promise, running]), `Sacty v2 Manager ${socket}`);
  assert.equal((await lstat(join(socket, '..'))).mode & 0o777, 0o700);

  // Refused before Docker is used.
  const client = new HttpBackend({ ...manager, image: 'worker:other' }, async () => assert.fail());
  await assert.rejects(client.ensure({ ...spec, image: 'worker:other' }), failure('access'));

  stop.abort();
  await running;
  await assert.rejects(access(socket), { code: 'ENOENT' });
});

test('a cluster manager that may publish collects abandoned publishers', async (t) => {
  const base = await directory(t);
  const calls = join(base, 'calls');
  // Stands in for a cluster that cannot be reached.
  const kubectl = `#!/bin/sh\nprintf '%s\\n' "$*" >> '${calls}'\nexit 1\n`;
  await writeFile(join(base, 'kubectl'), kubectl, { mode: 0o755 });
  const path = process.env['PATH'] ?? '';
  process.env['PATH'] = `${base}:${path}`;
  t.after(() => {
    process.env['PATH'] = path;
  });

  const manager: Backend = { kind: 'manager', workspace: 'task', image, socket: join(base, 'api.sock') };
  const settings = config({ backends: { cluster, manager } });
  const options = parseArguments(['-backend', 'cluster', '-publish']);
  const stop = new AbortController();
  const warned = Promise.withResolvers<string>();
  const running = runManager(settings, options, stop.signal, { ...silent, warn: warned.resolve });
  const ended = running.then(() => 'ended');
  assert.match(await Promise.race([warned.promise, ended]), /回収を確認できません/);
  assert.match(await readFile(calls, 'utf8'), /^--context example --namespace workers .*stage=publisher/);

  stop.abort();
  await running;
});

test('a definition is only read for a manager that may publish and was given the registrations', async (t) => {
  const base = await directory(t);
  const calls = join(base, 'calls');
  // Neither reaches anything. A publication would start with Docker.
  for (const name of ['docker', 'git']) {
    const script = `#!/bin/sh\necho '${name}' >> '${calls}'\nexit 1\n`;
    await writeFile(join(base, name), script, { mode: 0o755 });
  }
  const path = process.env['PATH'] ?? '';
  process.env['PATH'] = `${base}:${path}`;
  t.after(() => {
    process.env['PATH'] = path;
  });

  const manager: Backend = { kind: 'manager', workspace: 'task', image, socket: join(base, 'api.sock') };
  const settings = config({
    backends: { local: docker, manager },
    git_access: { repositories: ['https://github.com/example/'] },
  });
  const given = { SACTY_PROJECTS_JSON: '{"stock": "https://github.com/example/stock.git"}' };
  const publish = async (args: string, env: NodeJS.ProcessEnv): Promise<string[]> => {
    await writeFile(calls, '');
    const stop = new AbortController();
    const ready = Promise.withResolvers<string>();
    const output = { info: ready.resolve, warn: (line: string) => assert.fail(line) };
    const running = runManager(settings, parseArguments(args.split(' ')), stop.signal, output, env);
    await Promise.race([ready.promise, running]);
    try {
      const client = new HttpBackend(manager, async () => assert.fail());
      await assert.rejects(client.publish(publication), { code: 'unwritten' });
    } finally {
      stop.abort();
      await running;
    }
    return (await readFile(calls, 'utf8')).split('\n').filter((line) => line !== '');
  };
  assert.deepEqual(await publish('-backend local', given), []);
  assert.deepEqual(await publish('-backend local -publish', { HOME: base }), []);
  assert.deepEqual(await publish('-backend local -publish', given), ['git']);
});

test('a cluster manager can listen on loopback only', async () => {
  const backends = { cluster, manager: { ...loopback, base_url: 'http://0.0.0.0:4782' } };
  const options = parseArguments(['-backend', 'cluster']);
  const running = runManager(config({ backends }), options, AbortSignal.abort(), silent);
  await assert.rejects(running, failure('configuration'));
});

test('only an abandoned socket is replaced', async (t) => {
  const path = join(await directory(t), 'api.sock');
  const address = { kind: 'socket', host: 'kouba.local', path } as const;
  const create = () =>
    createManagerServer(service({ target: target({ ensure: async () => {} }) }), address.host);

  // Closing a server removes its file, unless the file has another name by then.
  const abandoned = createServer().listen(path);
  await once(abandoned, 'listening');
  await rename(path, `${path}.old`);
  await close(abandoned);
  await rename(`${path}.old`, path);

  const first = create();
  t.after(() => close(first));
  await listen(first, address);
  await assert.rejects(listen(create(), address), /待ち受け先/);
  const client = new HttpBackend({ kind: 'manager', workspace: 'task', image, socket: path }, async () => '');
  await client.ensure(spec);
});

test('another file or a shared directory is never used', async (t) => {
  const path = join(await directory(t), 'api.sock');
  await writeFile(path, 'keep');
  const server = createServer();
  await assert.rejects(listen(server, { kind: 'socket', host: 'kouba.local', path }), /待ち受け先/);
  assert.ok((await lstat(path)).isFile());

  const shared = join(await directory(t, 0o755), 'api.sock');
  await assert.rejects(listen(server, { kind: 'socket', host: 'kouba.local', path: shared }), /0700/);
});
