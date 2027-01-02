import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Readable, PassThrough } from 'node:stream';
import { test, type TestContext } from 'node:test';

import { newId } from '@sacty/contracts/digest';
import type { ApiRoute, ApiSession } from '@sacty/contracts/services';
import { apiMethods } from '@sacty/domain/services';
import { decodeAnswer } from '../src/decode/answer.js';
import { sample } from './prompt/requests.js';
import { apiCommand, serviceTool } from '../src/api/cli.js';
import { install, clearSession, receipts, loadSession } from '../src/api/session.js';
import { checkCall, endpoint, request, destination, forward, maxPayload } from '../src/api/transport.js';

const site = { name: 'wiki', project: 'stock', url: 'https://sample.invalid/wiki', write: false } as const;
const direct = { ...site, route: 'disabled' } as const;

test('only a recorded successful GET on this connection supports an external-only answer', () => {
  const job = sample('respond', { mode: 'ask', services: [site] }, 'codex');
  const text = JSON.stringify({
    reason: '調査しました。',
    answer: '出庫の手順書を確認しました。',
    evidence: [],
    unknowns: [],
    assumptions: [],
  });
  const read = { name: site.name, method: 'GET', status: 200 };
  for (const calls of [
    undefined,
    [],
    [{ ...read, method: 'POST' }],
    [{ ...read, status: 401 }],
    [{ ...read, name: 'other' }],
  ])
    assert.ok(decodeAnswer(job, text, undefined, calls).problem);
  assert.ok(decodeAnswer(job, text, undefined, [read]).response);
  const partial = JSON.stringify({
    ...JSON.parse(text),
    unmet: [
      {
        feature: '手順書',
        reason: '変更の依頼もあります。',
        done: '現行の手順を読みました。',
        remaining: '更新の許可が必要です。',
      },
    ],
  });
  assert.ok(decodeAnswer(job, partial, undefined, [read]).response);
  assert.equal(decodeAnswer(job, partial, undefined, []).response, undefined);
  assert.ok(decodeAnswer(sample('respond', { mode: 'ask' }), text, undefined, [read]).problem);
});

async function setup(t: TestContext, connections: ApiRoute[]) {
  const session = { id: newId(), expires: Date.now() + 60000, connections };
  t.after(() => clearSession(session.id));
  await install(Readable.from([JSON.stringify(session)]));
  return session;
}

test('anything except GET requires the grant for this service, on every route', () => {
  for (const route of ['disabled', 'standard', 'external'] as const) {
    for (const method of [...apiMethods, 'get', 'TRACE', 'CONNECT', 'POST ', 'PROPFIND']) {
      for (const write of [false, true]) {
        const run = () => checkCall({ ...site, route, write }, { name: 'wiki', method, path: '/api' });
        if (method === 'GET' || (write && apiMethods.some((v) => v === method))) assert.doesNotThrow(run);
        else assert.throws(run);
      }
    }
  }
  for (const path of [
    '../a',
    '//outside.invalid',
    'https://outside.invalid',
    '/a/../b',
    '/%2e%2e/b',
    '/%252e%252e',
    '/%2foutside',
    '/\\other',
    '/x#frag',
    '/x?_method=DELETE',
    '/x?%5fmethod=PUT',
    '/x?X-HTTP-Method-Override=POST',
    '/\n',
  ])
    assert.throws(() => endpoint(site.url, path), path);
  assert.throws(() => checkCall(direct, { name: 'wiki', method: 'GET', path: '/search', body: '{}' }));
  assert.equal(endpoint(site.url, '/search?text=a%20b').href, site.url + '/search?text=a%20b');
  assert.throws(() => destination({ ...site, route: 'external' }, newId()));
});

test('only the registered destination supplies the protocol, authority and base path', () => {
  const base = 'https://wiki.example.invalid:9443/site/wiki/';
  const relative = '/rest/content?url=https://other.invalid/doc?p=1&label=a%20b&label=c';
  const url = endpoint(base, relative);
  assert.equal(url.origin, 'https://wiki.example.invalid:9443');
  assert.equal(url.pathname, '/site/wiki/rest/content');
  assert.equal(url.searchParams.get('url'), 'https://other.invalid/doc?p=1');
  assert.deepEqual(url.searchParams.getAll('label'), ['a b', 'c']);
  assert.equal(endpoint('https://wiki.example.invalid', '/').pathname, '/');
  for (const invalid of ['file:///tmp', 'https://user@wiki.example.invalid', base + '?q=a', base + '#frag'])
    assert.throws(() => endpoint(invalid, '/rest'));
});

test('a worker registration cannot be replaced or broadened by a retry', async (t) => {
  const session = await setup(t, [direct]);
  const send = (s: ApiSession) => install(Readable.from([JSON.stringify(s)]));
  await send({ ...session, expires: session.expires + 1000 });
  await assert.rejects(send({ ...session, connections: [{ ...direct, write: true }] }));
  await assert.rejects(send({ ...session, expires: 1 }));
  await assert.rejects(loadSession(session.id, [{ ...site, write: true }]));
  await assert.rejects(loadSession('../other'));
  assert.deepEqual(await loadSession(session.id, [site]), session);
});

test('the real stdio tool chooses loopback or direct, and never follows redirects or relays secrets', async (t) => {
  const seen: string[] = [];
  const secret = 'only-the-direct-route';
  const server = createServer((req, res) => {
    seen.push([req.method, req.url, req.headers.authorization].join(' '));
    if (req.url === '/direct/redirect') res.writeHead(307, { location: '/direct/unexpected' });
    if (req.url === '/direct/unknown') res.writeHead(503);
    res.end(req.url === '/direct/echo' ? secret : '{"ok":true}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  const writable = { ...direct, write: true, url: base + '/direct', authorization: 'Bearer ' + secret };
  const session = await setup(t, [
    writable,
    { ...site, name: 'tickets', route: 'external', proxy: base + '/proxy' },
  ]);
  const call = (name: string, method: string, path: string) => ({ name, method, path });
  const messages = [
    { method: 'tools/list' },
    ...[
      call('tickets', 'GET', '/search'),
      call('tickets', 'PUT', '/anything'),
      call('wiki', 'GET', '/echo'),
      call('wiki', 'GET', '/redirect'),
      call('wiki', 'PUT', '/one'),
      call('wiki', 'PUT', '/one'),
      call('wiki', 'POST', '/unknown'),
      call('wiki', 'DELETE', '/two'),
    ].map((args) => ({ method: 'tools/call', params: { name: 'request', arguments: args } })),
  ];
  const input = messages.map((m, id) => Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, ...m }) + '\n'));
  const out = new PassThrough();
  let content = '';
  out.on('data', (chunk) => {
    content += chunk;
  });
  await apiCommand(['--mcp', session.id], Readable.from(input), out);
  assert.deepEqual(seen, [
    'GET /proxy/search ',
    'GET /direct/echo Bearer ' + secret,
    'GET /direct/redirect Bearer ' + secret,
    'PUT /direct/one Bearer ' + secret,
    'POST /direct/unknown Bearer ' + secret,
  ]);
  assert.ok(!content.includes(secret) && !content.includes('/proxy') && !content.includes('authorization'));
  const replies = content
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).result);
  assert.deepEqual(
    replies.slice(1).map((r) => r.isError),
    [false, true, true, true, false, true, true, true],
  );
  assert.deepEqual(
    (await receipts(session.id)).filter((r) => r.method !== 'GET'),
    [
      { name: 'wiki', method: 'PUT', status: 200 },
      { name: 'wiki', method: 'POST', status: 0 },
    ],
  );
  const tool = serviceTool(session);
  for (const args of [
    { ...call('wiki', 'GET', '/a'), headers: { Authorization: 'secret' } },
    call('unknown', 'GET', '/a'),
    call('wiki', 'HEAD', '/next'),
  ])
    assert.ok((await tool.call(args))?.isError);
  await assert.rejects(
    request(
      { ...writable, route: 'external', proxy: 'http://remote.invalid' },
      session.id,
      call('wiki', 'GET', '/a'),
    ),
  );
  const readOnly = { ...writable, route: 'standard' as const, write: false };
  await assert.rejects(forward(writable, call('wiki', 'GET', '/direct')));
  await assert.rejects(forward(readOnly, call('wiki', 'POST', '/forbidden')));
  await assert.rejects(forward({ ...readOnly, authorization: undefined }, call('wiki', 'GET', '/missing')));
  assert.throws(() => destination(readOnly, '../other'));
  assert.equal(seen.length, 5);
  assert.equal((await forward(readOnly, call('wiki', 'GET', '/source'))).status, 200);
  assert.equal(seen.at(-1), 'GET /direct/source Bearer ' + secret);
});

test('the API MCP accepts a fully escaped page up to the HTTP body limit and rejects a larger one before sending', async (t) => {
  const received: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      received.push(Buffer.concat(chunks).toString());
      res.end('{}');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const session = await setup(t, [{ ...direct, write: true, url: 'http://127.0.0.1:' + address.port }]);
  const page = JSON.stringify('"'.repeat((maxPayload - 2) / 2));
  assert.equal(Buffer.byteLength(page), maxPayload);
  const frames = [page + ' ', page].map((body, id) =>
    Buffer.from(
      JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: {
          name: 'request',
          arguments: { name: 'wiki', method: 'PUT', path: '/pages/1', body },
        },
      }) + '\n',
    ),
  );
  const out = new PassThrough();
  let content = '';
  out.on('data', (chunk) => {
    content += chunk;
  });
  await apiCommand(['--mcp', session.id], Readable.from(frames), out);
  const responses = content
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    responses.map((r) => [r.id, r.result?.isError]),
    [
      [0, true],
      [1, false],
    ],
  );
  assert.match(responses[0].result.content[0].text, /Not sent.*1048576/);
  assert.deepEqual(received, [page]);
});
