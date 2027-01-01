import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { bundle } from '../bundle.js';

const user = 'synthetic-user';
const tlsFlag = 0x0800;

/** TLS と caching_sha2_password に対応する MySQL が、接続の直後に送る挨拶。 */
function greeting(): Buffer {
  const body = Buffer.concat([
    Buffer.from('\n8.4.0\0'), // 先頭の改行 (10) は、プロトコルの版を表す。
    Buffer.alloc(12, 1), // 接続の番号と、乱数の前半。
    Buffer.from([0, 0x00, 0x8a, 255, 2, 0, 0x08, 0x00, 21]), // 機能、文字コード、状態、乱数の長さ。
    Buffer.alloc(10),
    Buffer.alloc(12, 1), // 乱数の後半。
    Buffer.from('\0caching_sha2_password\0'),
  ]);
  return Buffer.concat([Buffer.from([body.length, 0, 0, 0]), body]);
}

test('手元の MySQL には、認証情報を送る前に TLS を求める', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'sacty-driver-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const program = path.join(directory, 'driver-probe');
  await writeFile(program, await bundle(path.join(import.meta.dirname, '../driver-probe.ts')));

  const received: Buffer[] = [];
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    // 最初の要求だけを調べ、TLS の確立には進まない。
    socket.once('data', (data: Buffer) => {
      received.push(data);
      socket.destroy();
    });
    socket.write(greeting());
  });
  t.after(() => server.close());
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const address = server.address();
  assert(address !== null && typeof address === 'object');

  const url = `mysql://${user}:synthetic@127.0.0.1:${address.port}/sacty_test`;
  const probe = spawn(process.execPath, [program], {
    env: { SACTY_TEST_MYSQL_URL: url },
    stdio: 'ignore',
    timeout: 30_000,
  });
  await once(probe, 'exit');

  assert.equal(received.length, 1);
  const [request] = received;
  assert.equal(request.readUIntLE(0, 3), 32, 'TLS を求める要求の長さではありません');
  assert.notEqual(request.readUInt32LE(4) & tlsFlag, 0);
  assert.ok(!request.includes(user), '暗号化の前に利用者名を送りました');
});
