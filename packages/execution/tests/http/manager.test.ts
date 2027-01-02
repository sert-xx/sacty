import assert from 'node:assert/strict';
import { chmod, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import {
  ServiceSetupError,
  type PreviousPublication,
  type Publication,
  PublicationError,
} from '@sacty/contracts/backend';
import type { Backend as BackendConfig } from '@sacty/contracts/config';
import type { Spec } from '@sacty/contracts/job';
import { index } from '@sacty/domain/job';

import { HttpBackend } from '../../src/http.js';
import { decodeCall } from '../../src/http/messages.js';
import {
  apiRequest,
  bound,
  commit,
  failure,
  image,
  json,
  privateDirectory,
  recorder,
  request,
  serve,
  serveSocket,
} from './support.js';
import type { Received } from './support.js';

const settings: BackendConfig = { kind: 'manager', workspace: 'task', image };
const noSecret = (): Promise<string> => assert.fail('a manager needs no secret');
const connect = (config: Partial<BackendConfig>): HttpBackend =>
  new HttpBackend({ ...settings, ...config }, noSecret);

const publication: Publication = {
  id: '3'.repeat(32),
  github: 'example/project',
  branch: 'main',
  base: commit,
  issue: 0,
  title: 'Title',
  message: 'Message',
  patch: 'diff',
  body: '',
};

async function reply(t: TestContext, status: number, body: unknown): Promise<HttpBackend> {
  const url = await serve(
    t,
    recorder([], (response) => json(response, status, body)),
  );
  return connect({ base_url: url });
}

test('every operation sends its own fields in the published format', async (t) => {
  const received: Received[] = [];
  const source = { commit, files: { 'a.txt': { data: 'YQo=' } } };
  const manifest = index({ commit, files: source.files, excluded: 0 });
  const status = { id: bound.id, phase: 'running', instance: bound.instance };
  const replies: Record<string, unknown> = {
    '/v2/ensure': {},
    '/v2/inspect': { status },
    '/v2/load': { manifest },
    '/v2/submit': { status },
    '/v2/remove': {},
    '/v2/publish': { head: 'c'.repeat(40) },
  };
  const url = await serve(
    t,
    recorder(received, (response, { url = '' }) => json(response, 200, replies[url])),
  );
  const backend = connect({ base_url: url });

  await backend.ensure(bound);
  assert.deepEqual(await backend.inspect(bound), status);
  assert.deepEqual(await backend.load(bound, source), manifest);
  assert.deepEqual(await backend.submit(bound, request(bound)), status);
  await backend.remove(bound);
  assert.equal(await backend.publish(publication), 'c'.repeat(40));

  assert.deepEqual(
    received.map(({ method, url: path, body }) => [method, path, JSON.parse(body)]),
    [
      ['POST', '/v2/ensure', { spec: bound }],
      ['POST', '/v2/inspect', { spec: bound }],
      ['POST', '/v2/load', { spec: bound, source }],
      ['POST', '/v2/submit', { spec: bound, request: request(bound) }],
      ['POST', '/v2/remove', { spec: bound }],
      ['POST', '/v2/publish', { publication }],
    ],
  );
  for (const { headers } of received) {
    assert.equal(headers.host, url.slice('http://'.length));
    assert.equal(headers['content-type'], 'application/json');
    assert.equal(headers['x-kouba-protocol'], '2');
    assert.equal(headers.authorization, undefined);
  }
});

test('a Unix socket has a fixed host and must be in a private directory', async (t) => {
  const received: Received[] = [];
  const socket = await serveSocket(
    t,
    recorder(received, (response) => json(response, 200, {})),
  );
  const backend = connect({ socket });
  await backend.ensure(bound);
  assert.equal(received[0]?.headers.host, 'kouba.local');

  await chmod(dirname(socket), 0o750);
  await assert.rejects(backend.ensure(bound), failure('access'));
  assert.equal(received.length, 1);

  const file = join(await privateDirectory(t), 'api.sock');
  await writeFile(file, '');
  await assert.rejects(connect({ socket: file }).ensure(bound), failure('unavailable'));
});

test('the settings must name one endpoint on this host', () => {
  for (const base_url of [
    '',
    'http://localhost:4782',
    'http://0.0.0.0:4782',
    'http://[::]:4782',
    'http://192.0.2.1:4782',
    'https://127.0.0.1:4782',
    'http://127.0.0.1',
    'http://127.0.0.1:0',
    'http://127.0.0.1:65536',
    'http://127.0.0.1:4782/',
    'http://127.0.0.1:4782?a',
    'http://user@127.0.0.1:4782',
    'http://127.0.0.1:4782\n',
  ]) {
    assert.throws(() => connect({ base_url }), failure('configuration'), base_url);
  }
  const base_url = 'http://[::1]:4782';
  assert.doesNotThrow(() => connect({ base_url }));
  assert.throws(() => connect({ base_url, socket: '/run/manager/api.sock' }), failure('configuration'));
  assert.throws(
    () => new HttpBackend({ kind: 'manager', image, base_url }, noSecret),
    failure('configuration'),
  );
});

test('a reply that does not match the call is never accepted', async (t) => {
  const status = { id: bound.id, phase: 'ready', instance: bound.instance };
  const cases: [string, unknown][] = [
    ['invalid', null],
    ['invalid', {}],
    ['invalid', { status, head: commit }],
    ['invalid', { status, error: '' }],
    ['invalid', { status: { ...status, id: 'f'.repeat(32) } }],
    ['invalid', { status: { ...status, phase: 'finished' } }],
    ['invalid', { status: { ...status, extra: true } }],
    ['conflict', { status: { ...status, instance: 'instance-2' } }],
    ['conflict', { status: { id: bound.id, phase: 'ready' } }],
  ];
  for (const [code, body] of cases) {
    const backend = await reply(t, 200, body);
    await assert.rejects(backend.inspect(bound), failure(code), JSON.stringify(body));
  }
  await assert.rejects((await reply(t, 200, { head: 'main' })).publish(publication), failure('invalid'));
  await assert.rejects((await reply(t, 200, { status })).ensure(bound), failure('invalid'));
});

test('an environment that starts may already have an identity', async (t) => {
  const starting = { id: bound.id, phase: 'starting' };
  for (const status of [starting, { ...starting, instance: bound.instance }]) {
    assert.deepEqual(await (await reply(t, 200, { status })).inspect(bound), status);
  }
});

test('a manifest must describe the source that was sent', async (t) => {
  const other = index({ commit, files: { 'b.txt': { data: '' } }, excluded: 0 });
  const backend = await reply(t, 200, { manifest: other });
  await assert.rejects(backend.load(bound, { commit, files: { 'a.txt': { data: '' } } }), failure('invalid'));
});

test('packed skills are sent with the base, and a manager that loses them is noticed', async (t) => {
  const base = { commit, files: { 'a.txt': { data: 'YQo=' } } };
  const pack = { 'skills/audit/SKILL.md': { data: 'YQo=' } };
  const manifest = index({ ...base, excluded: 0 }, pack);
  const received: Received[] = [];
  const url = await serve(
    t,
    recorder(received, (response) => json(response, 200, { manifest })),
  );
  assert.deepEqual(await connect({ base_url: url }).load(bound, { ...base, pack }), manifest);
  assert.deepEqual(JSON.parse(received[0].body), { spec: bound, source: { ...base, pack } });

  const lost = await reply(t, 200, { manifest: index({ ...base, excluded: 0 }) });
  await assert.rejects(lost.load(bound, { ...base, pack }), failure('invalid'));
});

test('only known error codes are passed on', async (t) => {
  const cases: [string, number, unknown][] = [
    ['missing', 404, { error: 'missing' }],
    ['source', 422, { error: 'source' }],
    ['unavailable', 503, { error: 'unavailable' }],
    ['invalid', 500, { error: 'toString' }],
    ['invalid', 422, { error: 'image', message: 'private' }],
    ['invalid', 200, { error: 'missing' }],
    ['invalid', 204, {}],
  ];
  for (const [code, status, body] of cases) {
    await assert.rejects((await reply(t, status, body)).ensure(bound), failure(code), JSON.stringify(body));
  }
});

test('a rejection is only passed on from a publication and in its published form', async (t) => {
  for (const [status, code] of [
    [422, 'unwritten'],
    [422, 'refused'],
    [409, 'collision'],
  ] as const) {
    const backend = await reply(t, status, { error: code });
    await assert.rejects(backend.publish(publication), (error: unknown) => {
      return error instanceof PublicationError && error.code === code;
    });
    await assert.rejects(backend.ensure(bound), failure('invalid'), code);
  }
  const cases: [string, number, unknown][] = [
    ['invalid', 503, { error: 'refused' }],
    ['invalid', 200, { error: 'refused' }],
    ['invalid', 422, { error: 'refused', message: 'private' }],
    // These concern the environment, never the content on GitHub.
    ['conflict', 409, { error: 'conflict' }],
    ['access', 403, { error: 'access' }],
  ];
  for (const [code, status, body] of cases) {
    const backend = await reply(t, status, body);
    await assert.rejects(backend.publish(publication), failure(code), JSON.stringify(body));
  }
});

test('a revision is sent with the draft that it continues, or not at all', async (t) => {
  const received: Received[] = [];
  const url = await serve(
    t,
    recorder(received, (response) => json(response, 200, { head: 'c'.repeat(40) })),
  );
  const backend = connect({ base_url: url });
  const previous = { head: 'b'.repeat(40), number: 7 };
  const revision: Publication = { ...publication, previous };
  assert.equal(await backend.publish(revision), 'c'.repeat(40));
  const { body } = received[0];
  assert.deepEqual(JSON.parse(body), { publication: revision });
  assert.deepEqual(decodeCall('publish', Buffer.from(body)).body, { publication: revision });

  const { head, number } = previous;
  const malformed: unknown[] = [
    null,
    [],
    {},
    { head },
    { number },
    { head: 'main', number },
    { head, number: 0 },
    { head, number: 1.5 },
    { head, number: '7' },
    { ...previous, force: true },
  ];
  for (const wrong of malformed) {
    const changed: Publication = { ...publication, previous: wrong as PreviousPublication };
    const label = JSON.stringify(wrong);
    await assert.rejects(backend.publish(changed), failure('invalid'), label);
    const data = Buffer.from(JSON.stringify({ publication: changed }));
    assert.throws(() => decodeCall('publish', data), failure('invalid'), label);
  }
  assert.equal(received.length, 1);
});

test('ambiguous, redirected and oversized replies are refused', async (t) => {
  let visits = 0;
  const redirect = await serve(t, (_request, response) => {
    visits++;
    response.writeHead(307, { location: '/v2/other', 'content-type': 'application/json' }).end('{}');
  });
  await assert.rejects(connect({ base_url: redirect }).ensure(bound), failure('invalid'));
  assert.equal(visits, 1);

  const replies: [string | string[], string | Buffer][] = [
    ['text/html', '{}'],
    [['application/json', 'application/json'], '{}'],
    ['application/json', '{"status":1,"status":2}'],
    ['application/json', Buffer.from([0x7b, 0xff, 0x7d])],
    ['application/json', Buffer.alloc(12 * 1024 * 1024 + 1, 0x20)],
  ];
  for (const [type, body] of replies) {
    const url = await serve(t, (_request, response) => {
      // An array is sent as one header line for each item.
      response.setHeader('content-type', type).end(body);
    });
    await assert.rejects(connect({ base_url: url }).ensure(bound), failure('invalid'));
  }
});

test('a connection that closes early is not a result', async (t) => {
  const url = await serve(t, (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' });
    response.write('{}', () => response.destroy());
  });
  await assert.rejects(connect({ base_url: url }).ensure(bound), failure('unavailable'));
});

test('a caller can stop waiting', async (t) => {
  const stop = new AbortController();
  const url = await serve(t, () => stop.abort());
  await assert.rejects(connect({ base_url: url }).ensure(bound, stop.signal), failure('unavailable'));
});

test('an invalid call never reaches the manager', async (t) => {
  const received: Received[] = [];
  const url = await serve(
    t,
    recorder(received, (response) => json(response, 200, {})),
  );
  const backend = connect({ base_url: url });
  const unbound: Spec = { ...bound };
  delete unbound.instance;
  await assert.rejects(backend.load(unbound, { commit, files: {} }), failure('invalid'));
  await assert.rejects(backend.submit(unbound, request(unbound)), failure('invalid'));
  await assert.rejects(backend.submit(bound, { ...request(bound), id: 'f'.repeat(32) }), failure('invalid'));
  await assert.rejects(backend.submit(bound, { ...request(bound), checks: [] }), /検証コマンド/);
  await assert.rejects(backend.load(bound, { commit, files: null }), /取得元/);
  await assert.rejects(backend.ensure({ ...bound, image: 'other:test' }), failure('configuration'));
  for (const change of [{ id: 'x' }, { base: 'main' }, { issue: -1 }, { patch: '' }, { title: '' }]) {
    await assert.rejects(backend.publish({ ...publication, ...change }), failure('invalid'));
  }
  assert.equal(received.length, 0);
});

test('only a service submission can receive a definite pre-dispatch rejection', async (t) => {
  const backend = await reply(t, 422, { error: 'not_dispatched' });
  const spec: Spec = { ...bound, stage: 'respond' };
  await assert.rejects(backend.submit(spec, apiRequest(spec)), ServiceSetupError);
  await assert.rejects(backend.submit(bound, request(bound)), failure('invalid'));
  const other = await reply(t, 422, { error: 'configuration' });
  await assert.rejects(other.submit(spec, apiRequest(spec)), failure('configuration'));
});
