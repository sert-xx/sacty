import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Backend } from '@sacty/contracts/config';
import { SecretError } from '@sacty/config/secrets';

import { bridgeUsage, isBridge, parseBridgeArguments } from '../../src/bridge/arguments.js';
import { runBridge, startBridge } from '../../src/bridge.js';
import { config, directory, failure, image, target } from '../support.js';
import { attempt, client, start, token } from './support.js';

const variable = 'SACTY_V2_TEST_BRIDGE_TOKEN';
const docker: Backend = { kind: 'docker', image };
const base = ['bridge', '-backend', 'local', '-token-ref', `env:${variable}`];
const yaml = `version: 1
defaults:
  backend: local
projects:
  example:
    path: ./example
    checks: [[node, --test]]
providers:
  codex:
    auth: {mode: subscription}
backends:
  local: {kind: docker, image: worker:test}
`;

function provide(t: TestContext, value: string): void {
  process.env[variable] = value;
  t.after(() => {
    delete process.env[variable];
  });
}

test('only the command itself starts a bridge', () => {
  for (const args of ['bridge', 'bridge -backend local', '-config a.yaml bridge', '--config=a.yaml bridge']) {
    assert.ok(isBridge(args.split(' ')), args);
  }
  for (const args of ['', 'manager', '-backend bridge', '-config bridge', '-backend a bridge']) {
    assert.ok(!isBridge(args.split(' ')), args);
  }
});

test('the arguments are those of the bridge command', () => {
  assert.deepEqual(parseBridgeArguments(['bridge', '-backend', 'local']), {
    config: 'sacty-v2.yaml',
    backend: 'local',
    tokenRef: 'env:SACTY_V2_BRIDGE_TOKEN',
    address: { host: '127.0.0.1', port: 4781 },
    help: false,
  });
  const all = '-config /etc/a.yaml bridge -backend cluster -token-ref env:OTHER -listen [::1]:0';
  assert.deepEqual(parseBridgeArguments(all.split(' ')), {
    config: '/etc/a.yaml',
    backend: 'cluster',
    tokenRef: 'env:OTHER',
    address: { host: '::1', port: 0 },
    help: false,
  });
  for (const args of ['bridge -help', 'bridge --help', 'bridge -h', '-config a.yaml bridge -h']) {
    assert.ok(parseBridgeArguments(args.split(' ')).help, args);
  }
  for (const args of ['bridge -publish', 'bridge -as manager', 'bridge bridge', 'bridge -backend']) {
    assert.throws(() => parseBridgeArguments(args.split(' ')), /引数.*bridge -help/, args);
  }
});

test('the bridge can listen on loopback only', () => {
  const listen = (address: string) => parseBridgeArguments(['bridge', '-listen', address]).address;
  assert.deepEqual(listen('localhost:80'), { host: '127.0.0.1', port: 80 });
  const refused = ['0.0.0.0:4781', '[::]:4781', '192.0.2.1:4781', 'runtime.example:4781', ':4781', '::1:4781'];
  for (const address of [...refused, '127.0.0.1', '127.0.0.1:65536', '127.0.0.1:x']) {
    assert.throws(() => listen(address), /ループバック/, address);
  }
});

test('the backend must be a single target of this host, and the token strong', async (t) => {
  const others: Record<string, Backend>[] = [
    {},
    { other: docker },
    { local: { ...docker, workspace: 'task' } },
    { local: { kind: 'http', image, base_url: 'https://runtime.example', secret: 'env:OTHER' } },
    { local: { kind: 'manager', image, workspace: 'task', base_url: 'http://127.0.0.1:4782' } },
  ];
  const run = (backends: Record<string, Backend>, args = base) =>
    runBridge(config({ backends }), parseBridgeArguments(args), AbortSignal.abort(), () => assert.fail());
  for (const backends of others) {
    await assert.rejects(run(backends), /実行先を指定/, JSON.stringify(backends));
  }
  await assert.rejects(run({ local: docker }, ['bridge', '-backend', 'constructor']), /実行先を指定/);

  await assert.rejects(run({ local: docker }), SecretError);
  provide(t, 'x'.repeat(23));
  await assert.rejects(run({ local: docker }), /24文字/);
});

test('the bridge serves its address until it is stopped', async (t) => {
  provide(t, token);
  const stop = new AbortController();
  const ready = Promise.withResolvers<string>();
  const options = parseBridgeArguments([...base, '-listen', '127.0.0.1:0']);
  const running = runBridge(config({ backends: { local: docker } }), options, stop.signal, ready.resolve);
  const line = String(await Promise.race([ready.promise, running]));
  const [, address = ''] = /^Sacty v2 bridge (127\.0\.0\.1:[1-9][0-9]*)$/.exec(line) ?? [];
  assert.notEqual(address, '', line);

  // Both are refused before Docker is used.
  await assert.rejects(client(address, 'another-synthetic-token-only').ensure(attempt), SecretError);
  const other = { ...attempt, image: 'worker:other' };
  await assert.rejects(client(address, token, other.image).ensure(other), failure('invalid'));

  stop.abort();
  await running;
  await assert.rejects(client(address).ensure(attempt), failure('unavailable'));
});

test('the bridge starts with the arguments that its help shows', async (t) => {
  provide(t, token);
  const file = join(await directory(t), 'settings.yaml');
  await writeFile(file, yaml);
  const stop = new AbortController();
  const ready = Promise.withResolvers<string>();
  const args = ['-config', file, ...base, '-listen', '127.0.0.1:0'];
  assert.ok(isBridge(args));
  const running = startBridge(args, stop.signal, ready.resolve);
  assert.match(String(await Promise.race([ready.promise, running])), /^Sacty v2 bridge 127\.0\.0\.1:[1-9]/);
  stop.abort();
  await running;
});

test('an address in use is reported', async (t) => {
  provide(t, token);
  const options = parseBridgeArguments([...base, '-listen', `127.0.0.1:${await start(t, target({}))}`]);
  const settings = config({ backends: { local: docker } });
  const running = runBridge(settings, options, AbortSignal.abort(), () => assert.fail());
  await assert.rejects(running, /待ち受け先/);
});

test('the program offers the bridge next to the manager', () => {
  const program = join(import.meta.dirname, '..', '..', 'src', 'main.ts');
  const args = ['--import', 'tsx', program, 'bridge', '-help'];
  const { status, stdout, stderr } = spawnSync(process.execPath, args, {
    cwd: import.meta.dirname,
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(status, 0, stderr);
  assert.equal(stdout, `${bridgeUsage}\n`);
});
