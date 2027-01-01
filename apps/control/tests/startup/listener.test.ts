import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { RequestListener, ServerResponse } from 'node:http';
import { connect, createServer, type Socket } from 'node:net';
import { test, type TestContext } from 'node:test';

import { createListener, type Listener } from '../../src/startup/listener.js';

const anyPort = { host: '127.0.0.1', port: 0 };
const get = 'GET / HTTP/1.1\r\nHost: localhost\r\n\r\n';

async function start(t: TestContext, handler: RequestListener): Promise<{ listener: Listener; port: number }> {
  const listener = createListener(handler);
  t.after(() => listener.close(0));
  return { listener, port: (await listener.listen(anyPort)).port };
}

async function open(t: TestContext, port: number): Promise<Socket> {
  const socket = connect(port, anyPort.host);
  t.after(() => socket.destroy());
  // The server may reset a connection that it no longer wants.
  socket.on('error', () => undefined);
  await once(socket, 'connect');
  return socket;
}

test('a current reply finishes, but no further request starts', async (t) => {
  const started: ServerResponse[] = [];
  const first = Promise.withResolvers<ServerResponse>();
  const { listener, port } = await start(t, (_request, response) => {
    started.push(response);
    first.resolve(response);
  });
  const socket = await open(t, port);
  let received = '';
  socket.on('data', (data: Buffer) => (received += data.toString()));
  socket.write(get);
  const response = await first.promise;

  const closed = listener.close(5_000);
  socket.write(get);
  const late = connect(port, anyPort.host);
  await assert.rejects(once(late, 'connect'), { code: 'ECONNREFUSED' });
  response.end('complete');
  await closed;
  if (!socket.closed) await once(socket, 'close');
  assert.match(received, /^HTTP\/1\.1 200 [^]*complete/);
  assert.equal(started.length, 1);
});

test('neither an unused connection nor an endless reply prevents the end', async (t) => {
  const asked = Promise.withResolvers<void>();
  const { listener, port } = await start(t, () => asked.resolve());
  await open(t, port);
  const begin = performance.now();
  (await open(t, port)).write(get);
  await asked.promise;
  await listener.close(50);

  const unused = await start(t, () => assert.fail());
  await open(t, unused.port);
  await unused.listener.close(8_000);
  assert.ok(performance.now() - begin < 4_000);
});

test('a local start cannot take over another program listening on every IPv4 address', async (t) => {
  const owner = createServer((socket) => socket.destroy());
  t.after(() => {
    owner.close();
  });
  owner.listen(0, '0.0.0.0');
  await once(owner, 'listening');
  const address = owner.address();
  assert.ok(address && typeof address !== 'string');
  const second = createListener(() => assert.fail());
  t.after(() => second.close(0));
  await assert.rejects(second.listen({ ...anyPort, port: address.port }), /--port/);
  assert.ok(owner.listening);
});

test('a port in use is an error that names a way out', async (t) => {
  const { port } = await start(t, () => undefined);
  const second = createListener(() => undefined);
  await assert.rejects(second.listen({ ...anyPort, port }), /-listen で別のポート/);
  await second.close(0);
});
