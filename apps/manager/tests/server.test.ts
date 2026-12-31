import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { maxManagerRequest, PublicationError, type PublicationRejection } from '@sacty/contracts/backend';
import { rejectionStatus } from '@sacty/execution/http/messages';

import { managerAccess } from '../src/access.js';
import { createManagerServer, createProbeServer } from '../src/server.js';
import type { ManagerService } from '../src/service.js';
import { commit, config, project, publication, service, spec, target } from './support.js';

const headers = ['Host: kouba.local', 'X-Kouba-Protocol: 2', 'Content-Type: application/json'];
const body = JSON.stringify({ spec });

async function start(t: TestContext, manager: ManagerService, properties: object = {}): Promise<number> {
  const server = Object.assign(createManagerServer(manager, 'kouba.local'), properties);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

interface Exchange {
  line?: string;
  headers?: readonly string[];
  body?: string | Buffer;
  length?: number;
  /** Closes the sending side right after the request. */
  halfClose?: boolean;
  /** Sends the body after a pause, so that a server that does not wait for it closes first. */
  late?: boolean;
  /**
   * Sends the headers and the body together. The server closes the connection
   * at malformed headers, and data that arrives afterwards would reset it.
   */
  together?: boolean;
}

/** Sends exact bytes. An HTTP client would correct them. */
async function send(port: number, options: Exchange): Promise<string> {
  const data = Buffer.from(options.body ?? body);
  const lines = [
    options.line ?? 'POST /v2/ensure HTTP/1.1',
    ...(options.headers ?? headers),
    `Content-Length: ${options.length ?? data.length}`,
    'Connection: close',
  ];
  const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true });
  const chunks: Buffer[] = [];
  socket.on('data', (chunk: Buffer) => chunks.push(chunk));
  if (options.together === true) socket.cork();
  socket.write(`${lines.join('\r\n')}\r\n\r\n`);
  if (options.late === true) await sleep(50);
  if (options.halfClose === true) socket.end(data);
  else socket.write(data);
  socket.uncork();
  await once(socket, 'end');
  socket.destroy();
  return Buffer.concat(chunks).toString();
}

const started = (calls: string[]) =>
  service({ target: target({ ensure: async ({ id }) => void calls.push(id) }) });

test('a valid request is answered in the published format', async (t) => {
  const calls: string[] = [];
  const reply = await send(await start(t, started(calls)), {});
  assert.match(reply, /^HTTP\/1\.1 200 /);
  assert.match(reply, /\r\nContent-Type: application\/json\r\n/);
  assert.match(reply, /\r\nCache-Control: no-store\r\n/);
  assert.match(reply, /\r\n\r\n\{\}$/);
  assert.deepEqual(calls, [spec.id]);
});

test('requests of a browser and ambiguous headers are refused', async (t) => {
  const calls: string[] = [];
  const port = await start(t, started(calls));
  const without = (name: string): string[] => headers.filter((line) => !line.startsWith(name));
  const cases: Exchange[] = [
    { headers: [...headers, 'Origin: null'] },
    { headers: [...headers, 'Sec-Fetch-Site: same-origin'] },
    { headers: [...headers, 'Sec-Fetch-Mode: cors'] },
    { headers: without('Host') },
    { headers: [...without('Host'), 'Host: manager.example'] },
    { headers: [...without('Host'), 'Host: 127.0.0.1:4782'] },
    { headers: [...headers, 'Host: manager.example'] },
    { headers: without('X-Kouba') },
    { headers: [...headers, 'X-Kouba-Protocol: 1'] },
    { headers: [...headers, 'X-Kouba-Protocol: 2'] },
    { headers: [...without('Content-Type'), 'Content-Type: text/plain'] },
    { headers: [...headers, 'Content-Type: application/json'] },
    { line: 'GET /v2/ensure HTTP/1.1' },
    { line: 'PUT /v2/ensure HTTP/1.1' },
    { line: 'POST /v2/ensure?a=1 HTTP/1.1' },
    { line: 'POST http://kouba.local/v2/ensure HTTP/1.1' },
    { line: 'POST /v1/ensure HTTP/1.1' },
  ];
  for (const item of cases) {
    const reply = await send(port, item);
    assert.match(reply, /^HTTP\/1\.1 403 [^]*\r\n\r\n\{"error":"access"\}$/, JSON.stringify(item));
    assert.doesNotMatch(reply, /Access-Control/i);
  }
  assert.deepEqual(calls, []);
});

test('a refusal also reaches a client that is still sending', async (t) => {
  const calls: string[] = [];
  const port = await start(t, started(calls));
  const late: Exchange = { body: Buffer.alloc(1024 * 1024, 0x20), late: true };
  const access = /^HTTP\/1\.1 403 [^]*\r\n\r\n\{"error":"access"\}$/;
  assert.match(await send(port, { ...late, headers: [...headers, 'Origin: null'] }), access);
  assert.match(await send(port, { ...late, line: 'POST /v1/ensure HTTP/1.1' }), access);
  assert.deepEqual(calls, []);
});

test('a request with an ambiguous length starts nothing', async (t) => {
  const calls: string[] = [];
  const port = await start(t, started(calls));
  // The correct length follows each line, so that the body alone would be accepted.
  for (const line of ['Content-Length: 0', `Content-Length: ${body.length}`, 'Transfer-Encoding: chunked']) {
    const reply = await send(port, { headers: [...headers, line], together: true });
    assert.match(reply, /^HTTP\/1\.1 400 /, line);
  }
  assert.deepEqual(calls, []);
});

test('a body outside the contract starts nothing', async (t) => {
  const calls: string[] = [];
  const port = await start(t, started(calls));
  const cases: Exchange[] = [
    { body: '' },
    { body: 'null' },
    { body: `${body}{}` },
    { body: `{"spec":{},"spec":${JSON.stringify(spec)}}` },
    { body: JSON.stringify({ spec, publication: null }) },
    { body: JSON.stringify({ spec: { ...spec, privileged: true } }) },
    { body: JSON.stringify({ spec: { ...spec, runtime: undefined, instance: undefined } }) },
    { body: Buffer.from([0x7b, 0xff, 0x7d]) },
    { line: 'POST /v2/exec HTTP/1.1' },
    { line: 'POST /v2/submit HTTP/1.1' },
    { body: Buffer.alloc(maxManagerRequest + 1, 0x20) },
  ];
  for (const item of cases) {
    assert.match(await send(port, item), /^HTTP\/1\.1 400 [^]*\r\n\r\n\{"error":"invalid"\}$/);
  }
  assert.deepEqual(calls, []);
});

test('a part of a listed repository is loaded as requested, but not published', async (t) => {
  const loaded: unknown[] = [];
  const entry = { digest: 'd'.repeat(64), lines: 1, bytes: 1 };
  const manifest = { commit, entries: { 'src/a': entry } };
  const git_access = { repositories: ['https://github.com/example/warehouse.git'] };
  const manager = service({
    access: managerAccess(config({ git_access }), 'manager'),
    publisher: async () => assert.fail('unexpected publication'),
    target: target({
      load: async (_spec, source) => {
        loaded.push(source);
        return manifest;
      },
    }),
  });
  const port = await start(t, manager);
  const source = { commit, github: 'example/warehouse', paths: ['src'], files: null };
  const load = (change: object): Promise<string> => {
    const content = { spec: { ...spec, remote: true }, source: { ...source, ...change } };
    return send(port, { line: 'POST /v2/load HTTP/1.1', body: JSON.stringify(content) });
  };
  assert.match(await load({}), /^HTTP\/1\.1 200 /);
  for (const paths of [[], ['src', 'src'], ['./src'], ['src/'], ['../src'], ['/src'], ['.env']]) {
    assert.match(await load({ paths }), /^HTTP\/1\.1 400 /, JSON.stringify(paths));
  }
  assert.match(await load({ github: 'example/other' }), /^HTTP\/1\.1 403 /);
  assert.deepEqual(loaded, [source]);

  const content = JSON.stringify({ publication: { ...publication, github: source.github } });
  const published = await send(port, { line: 'POST /v2/publish HTTP/1.1', body: content });
  assert.match(published, /^HTTP\/1\.1 422 [^]*\{"error":"unwritten"\}$/);
});

test('an unknown failure exposes nothing', async (t) => {
  const failing = async (): Promise<never> => {
    throw new Error('synthetic-secret');
  };
  const reply = await send(await start(t, service({ target: target({ ensure: failing }) })), {});
  assert.match(reply, /^HTTP\/1\.1 503 [^]*\r\n\r\n\{"error":"unavailable"\}$/);
  assert.doesNotMatch(reply, /synthetic/);
});

test('a proven rejection of a publication is answered as nothing but its code', async (t) => {
  const access = { projects: [project], images: [] };
  const exchange: Exchange = { line: 'POST /v2/publish HTTP/1.1', body: JSON.stringify({ publication }) };
  for (const [code, status] of Object.entries(rejectionStatus)) {
    const publisher = async (): Promise<never> => {
      throw new PublicationError(code as PublicationRejection, 'synthetic-secret');
    };
    const reply = await send(await start(t, service({ access, publisher })), exchange);
    assert.ok(reply.startsWith(`HTTP/1.1 ${status} `), reply);
    assert.ok(reply.endsWith(`\r\n\r\n{"error":"${code}"}`), reply);
    assert.doesNotMatch(reply, /synthetic/);
  }
  const unpermitted = await send(await start(t, service({ access })), exchange);
  assert.match(unpermitted, /^HTTP\/1\.1 422 [^]*\r\n\r\n\{"error":"unwritten"\}$/);
});

test('a client that closes its sending side still receives the reply', async (t) => {
  // Long enough for the server to notice the closed side.
  const slow = target({
    ensure: async () => void (await sleep(50)),
    inspect: async ({ id }) => {
      await sleep(50);
      return { id, phase: 'missing' };
    },
  });
  const port = await start(t, service({ target: slow }));
  const inspect: Exchange = { line: 'POST /v2/inspect HTTP/1.1', halfClose: true };
  assert.match(await send(port, inspect), /^HTTP\/1\.1 200 [^]*"phase":"missing"/);
  assert.match(await send(port, { halfClose: true }), /^HTTP\/1\.1 200 [^]*\r\n\r\n\{\}$/);

  // Once this reply arrives as well, the server no longer needs the property.
  const standard = await start(t, service({ target: slow }), { httpAllowHalfOpen: false });
  assert.equal(await send(standard, inspect), '');
});

test('a truncated request starts nothing', async (t) => {
  const calls: string[] = [];
  const port = await start(t, started(calls));
  // The part that arrives is valid by itself.
  const reply = await send(port, { length: body.length + 1, halfClose: true });
  assert.doesNotMatch(reply, /^HTTP\/1\.1 200 /);
  assert.deepEqual(calls, []);
});

test('the startup check has its own server without any operation', async (t) => {
  const server = createProbeServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  assert.match(await send(port, { line: 'GET /readyz HTTP/1.1' }), /^HTTP\/1\.1 204 /);
  assert.match(await send(port, {}), /^HTTP\/1\.1 404 /);
  assert.match(await send(port, { line: 'GET /readyz?a HTTP/1.1' }), /^HTTP\/1\.1 404 /);
  assert.match(await send(port, { line: 'GET /readyz HTTP/1.1', late: true }), /^HTTP\/1\.1 204 /);
  assert.match(await send(port, { late: true }), /^HTTP\/1\.1 404 /);
});
