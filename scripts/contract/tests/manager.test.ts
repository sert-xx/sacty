import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmod, lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Spec } from '@sacty/contracts/job';

import { Client } from '../client.js';
import { ManagerProcess } from '../process.js';
import { checkProtocol } from '../protocol.js';

// コンテナを使わずに確かめられる範囲。全体は scripts/test-manager.sh で実行する。

const root = path.resolve(import.meta.dirname, '../../..');
const example = path.join(root, 'examples/manager/local.mjs');
const image = 'sacty-v2-demo:dev';
const spec: Spec = {
  runtime: 'a'.repeat(32),
  id: 'b'.repeat(32),
  image,
  stage: 'verify',
  ttl_seconds: 30,
};

/** 呼び出しを記録し、container に書いた内容の照会と、その削除にだけ応じる docker の代役。 */
const docker = `#!/bin/sh
cd "$(dirname "$0")" || exit 1
printf '%s\\n' "$*" >>calls
for name do :; done
case "$1 $2" in
  'container inspect') cat container 2>/dev/null || { echo "No such container: $name" >&2; exit 1; } ;;
  'container rm') rm container ;;
  *) exit 1 ;;
esac
`;

/** ソケットのパスには上限がある。ソースは深い場所にも展開されるので、その下には作らない。 */
async function directory(t: TestContext): Promise<string> {
  const created = await mkdtemp(path.join(tmpdir(), 'sacty-'));
  t.after(() => rm(created, { recursive: true, force: true }));
  return created;
}

function connect(socket: string): Client {
  return new Client(socket, AbortSignal.timeout(20_000));
}

test('独立した実装は契約外の要求を拒み、強制終了の後も同じ場所で起動できる', async (t) => {
  const socket = path.join(await directory(t), 'api.sock');
  const manager = new ManagerProcess([process.execPath, example, socket, image], socket);
  t.after(() => manager.abandon());
  await manager.start();
  await checkProtocol(connect(socket));

  await manager.kill();
  assert.ok((await lstat(socket)).isSocket());
  await manager.start();
  await checkProtocol(connect(socket));

  await manager.stop();
  await assert.rejects(lstat(socket), { code: 'ENOENT' });
});

test('独立した実装は、許可していない作業を始めず、その作業が残した環境だけを片付ける', async (t) => {
  const dir = await directory(t);
  const socket = path.join(dir, 'api.sock');
  await writeFile(path.join(dir, 'docker'), docker, { mode: 0o755 });
  const search = `PATH=${dir}${path.delimiter}${process.env.PATH ?? ''}`;
  const command = ['/usr/bin/env', search, process.execPath, example, socket, image];
  const manager = new ManagerProcess(command, socket);
  t.after(() => manager.abandon());
  await manager.start();
  const client = connect(socket);

  const retired: Spec = { ...spec, image: 'sacty-v2-demo:retired' };
  // 起動を断られた依頼は、環境がないことを確かめて終われる。
  for (const refused of [retired, { ...spec, remote: true }]) {
    await client.refused('ensure', { spec: refused }, 403, 'access');
    await client.remove(refused);
    assert.deepEqual(await client.inspect(refused), { id: spec.id, phase: 'missing' });
  }

  const id = 'c'.repeat(64);
  const entry = JSON.stringify(['/usr/local/bin/sacty-runtime']);
  const args = JSON.stringify(['runtime', spec.runtime, 'local', '300']);
  const place = (phase: string, owner = spec.runtime, used = retired.image) =>
    writeFile(path.join(dir, 'container'), [id, owner, phase, used, entry, args].join('|'));

  await place('running');
  for (const operation of ['ensure', 'inspect', 'load', 'submit'] as const) {
    await client.refused(operation, { spec: retired }, 403, 'access');
  }
  // 別の実体、取得方法、所有者、イメージの環境は消さない。
  for (const change of [{ instance: 'd'.repeat(64) }, { remote: true }]) {
    await client.refused('remove', { spec: { ...retired, ...change } }, 409, 'conflict');
  }
  await place('running', 'f'.repeat(32));
  await client.refused('remove', { spec: retired }, 409, 'conflict');
  await place('running', spec.runtime, image);
  await client.refused('remove', { spec: retired }, 409, 'conflict');

  await place('exited');
  assert.deepEqual(await client.inspect(retired), { id: spec.id, phase: 'lost' });
  await place('running');
  await client.remove({ ...retired, instance: id });
  assert.deepEqual(await client.inspect(retired), { id: spec.id, phase: 'missing' });

  const calls = (await readFile(path.join(dir, 'calls'), 'utf8')).trim().split('\n');
  const changes = calls.filter((call) => !call.startsWith('container inspect '));
  assert.deepEqual(changes, [`container rm -f ${id}`]);
  await manager.stop();
});

test('独立した実装は、ほかの利用者も入れるディレクトリでは起動しない', async (t) => {
  const shared = await directory(t);
  await chmod(shared, 0o755);
  const socket = path.join(shared, 'api.sock');
  const manager = new ManagerProcess([process.execPath, example, socket, image], socket);
  t.after(() => manager.abandon());

  await assert.rejects(manager.start(), /起動せずに終了/);
});

test('長すぎるソケットの指定は書き換えず、Manager を起動する前に直し方を示して断る', () => {
  const socket = `/${'あ'.repeat(33)}/x.sock`;
  const options = ['--import', 'tsx', 'scripts/contract/manager.ts', '--socket', socket, '--image', image];
  const command = [process.execPath, '--eval', 'console.log("started")'];
  const { status, stdout, stderr } = spawnSync(process.execPath, [...options, '--', ...command], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.deepEqual({ status, stdout }, { status: 1, stdout: '' });
  assert.match(stderr, /103 バイト.*--socket に.*0700/);
});

test('稼働中の Manager のソケットを、別の Manager の検査に使わない', async (t) => {
  const socket = path.join(await directory(t), 'api.sock');
  const server = createServer().listen(socket);
  await once(server, 'listening');
  t.after(() => server.close());

  await assert.rejects(new ManagerProcess([process.execPath, '--version'], socket).start(), /別の Manager/);
});

test('要求を読み終えてから拒否する Manager も検査でき、失敗した入力が分かる', async (t) => {
  const socket = path.join(await directory(t), 'api.sock');
  const received: string[] = [];
  let typeless = '';
  // 要求の後に余分なデータがあれば、この応答より先に Node が構文の誤りを返す。
  const server = createServer((request, response) => {
    const { method = '' } = request;
    request.resume();
    request.on('end', () => {
      received.push(method);
      if (method !== typeless) response.setHeader('Content-Type', 'application/json');
      response.writeHead(403).end('{"error":"access"}');
    });
  }).listen(socket);
  await once(server, 'listening');
  t.after(() => server.close());

  // 契約外の要求はすべて合格し、400 を求める最初の入力で初めて失敗する。
  await assert.rejects(checkProtocol(connect(socket)), /^Error: 途中で終わる JSON: /);
  assert.deepEqual(received, [...Array<string>(6).fill('POST'), 'GET', 'POST']);

  typeless = 'GET';
  await assert.rejects(checkProtocol(connect(socket)), /^Error: GET: GET \/v2\/ensure への HTTP 403 .*なし/);
});

test('契約に合わない応答を合格にしない', async (t) => {
  const socket = path.join(await directory(t), 'api.sock');
  let reply = '';
  let headers: Record<string, string> = {};
  const server = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { 'Content-Type': 'application/json', ...headers });
    response.end(reply);
  }).listen(socket);
  await once(server, 'listening');
  t.after(() => server.close());
  const bound: Spec = { ...spec, instance: 'expected' };
  const inspect = (status: object, extra: object = {}) => {
    reply = JSON.stringify({ status: { id: spec.id, ...status }, ...extra });
    return connect(socket).inspect(bound);
  };

  assert.equal((await inspect({ phase: 'ready', instance: 'expected' })).phase, 'ready');
  await assert.rejects(inspect({ phase: 'ready', instance: 'another' }), /別の実体/);
  await assert.rejects(inspect({ phase: 'ready' }), /実体 ID/);
  await assert.rejects(inspect({ phase: 'finished', instance: 'expected' }));
  await assert.rejects(inspect({ phase: 'ready', instance: 'expected', id: 'c'.repeat(32) }));
  await assert.rejects(inspect({ phase: 'missing' }, { note: '' }));
  await assert.rejects(connect(socket).ensure(spec));

  headers = { 'Access-Control-Allow-Origin': '*' };
  await assert.rejects(inspect({ phase: 'ready', instance: 'expected' }));
  headers = { 'Content-Type': 'text/plain' };
  await assert.rejects(inspect({ phase: 'ready', instance: 'expected' }));
});
