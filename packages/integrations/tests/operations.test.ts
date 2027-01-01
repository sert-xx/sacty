import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { digest } from '@sacty/contracts/digest';
import { NotDispatched, type Invocation, type Location } from '@sacty/contracts/operations';
import { fieldDestination } from '@sacty/domain/operations';
import { operationRunner, useTool, serveTool } from '../src/operations/invoke.js';

async function fixture(t: TestContext, handler: RequestListener) {
  const server = createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const socket = server.address();
  assert.ok(socket && typeof socket !== 'string');
  const resource = 'http://127.0.0.1:' + socket.port + '/register/2',
    field = 'title';
  const location: Location = {
    backend: { kind: 'docker', image: 'test' },
    registration: {
      project: 'warehouse',
      backend: 'local',
      label: 'title',
      effect: 'visible',
      route: 'standard',
      adapter: 'json-field',
      resource,
      field,
      values: ['new'],
    },
  };
  const call: Invocation = {
    connection: 'edit',
    action: 'replace',
    route: 'standard',
    destination: fieldDestination(resource, field),
    before: { value: 'old', version: '"1"' },
    value: 'new',
    key: digest('human'),
    until: Date.now() + 180000,
  };
  const operate = operationRunner(async ({ registration }, call) => {
    const input = { registration, call };
    const proxy = await serveTool(input, 'test-only-token', 0);
    try {
      return await useTool(input, undefined, proxy.port);
    } finally {
      await proxy.close();
    }
  });
  return { location, call, operate };
}

test('a blank string may be read and filled in, but a new blank value is never accepted', async (t) => {
  let writes = 0;
  const { call, location, operate } = await fixture(t, (req, res) => {
    if (req.method === 'PATCH') {
      assert.equal(req.headers['if-match'], '"1"');
      writes++;
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json', ETag: writes ? '"2"' : '"1"' });
    res.end(JSON.stringify({ title: writes ? 'new' : '' }));
  });
  const { before, value, ...base } = call;
  assert.equal(value, 'new');
  const read = { ...base, action: 'inspect' } as const;
  const first = await operate(location, read);
  assert.equal(first.outcome, 'current');
  const empty = { version: before!.version, value: '' };
  assert.deepEqual(first, { outcome: 'current', reading: empty });
  assert.equal((await operate(location, { ...call, before: empty, value: '' })).outcome, 'mismatch');
  assert.equal((await operate(location, { ...call, before: empty })).outcome, 'applied');
  assert.equal(writes, 1);
});

test('one dropped PATCH can be confirmed by a GET without sending a second write', async (t) => {
  let writes = 0,
    last = '';
  const { call, location, operate } = await fixture(t, (req, res) => {
    if (req.method === 'PATCH') {
      last = String(req.headers['idempotency-key']);
      writes++;
      res.destroy();
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'application/json',
      ETag: writes ? '"2"' : '"1"',
      ...(last && { 'Sacty-Last-Operation': last }),
    });
    res.end(JSON.stringify({ title: writes ? 'new' : 'old', other: 'private' }));
  });
  assert.deepEqual(await operate(location, call), { outcome: 'unknown' });
  const read = { ...call, action: 'reconcile' as const };
  assert.deepEqual(await operate(location, read), {
    outcome: 'applied',
    reading: { version: '"2"', value: 'new' },
  });
  last = '';
  assert.deepEqual(await operate(location, read), {
    outcome: 'matched',
    reading: { version: '"2"', value: 'new' },
  });
  assert.equal(writes, 1);
});

test('never follows redirects, forwards a token, trusts a weak ETag or writes on an invalid read', async (t) => {
  let mode = 'redirect',
    redirected = 0,
    writes = 0;
  const { call, location, operate } = await fixture(t, (req, res) => {
    if (req.method !== 'GET') writes++;
    if (req.url === '/moved') redirected++;
    if (mode === 'redirect') {
      res.writeHead(302, { Location: '/moved' });
      res.end();
      return;
    }
    if (mode === 'denied') {
      res.writeHead(401);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json', ETag: mode === 'weak' ? 'W/"1"' : '"1"' });
    res.end(
      mode === 'duplicate'
        ? '{"title":"first","title":"second"}'
        : JSON.stringify({ title: mode === 'echo' ? 'test-only-token' : 'old' }),
    );
  });
  for (mode of ['redirect', 'weak', 'duplicate', 'echo'])
    assert.deepEqual(await operate(location, call), { outcome: 'not_sent' });
  mode = 'denied';
  assert.deepEqual(await operate(location, call), { outcome: 'denied' });
  assert.deepEqual(await operate(location, { ...call, action: 'reconcile' }), { outcome: 'unknown' });
  assert.equal(writes + redirected, 0);
});
test('a mismatched registration or malformed success cannot confirm, and a negative read needs time', async (t) => {
  let started = 0;
  const { call, location, operate } = await fixture(t, (_, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"1"' });
    res.end('{"title":"old"}');
  });
  const wrong = operationRunner(async () => {
    started++;
    return { operation: call.key, outcome: 'applied', value: 'new', version: '"2"' };
  });
  for (const altered of [
    { destination: digest('different') },
    { value: 'wrong' },
    { route: 'disabled' as const },
    { page: {} as never },
  ])
    assert.equal((await wrong(location, { ...call, ...altered })).outcome, 'mismatch');
  assert.equal(started, 0);
  assert.equal((await wrong(location, call)).outcome, 'unknown');
  const read = { ...call, action: 'reconcile' as const };
  assert.equal((await operate(location, read)).outcome, 'unknown');
  assert.equal((await operate(location, { ...read, until: Date.now() - 60000 })).outcome, 'not_applied');
  const down = operationRunner(async () => {
    throw new NotDispatched();
  });
  assert.equal((await down(location, read)).outcome, 'unknown');
  assert.equal((await down(location, call)).outcome, 'not_sent');
});

test('a stale check before PATCH, a conflicting update and a delayed own write are distinguished', async (t) => {
  let version = '"2"',
    value = 'old',
    last = '',
    writes = 0;
  const { call, location, operate } = await fixture(t, (req, res) => {
    if (req.method === 'PATCH') {
      writes++;
      res.writeHead(409);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json', ETag: version, 'Sacty-Last-Operation': last });
    res.end(JSON.stringify({ title: value }));
  });
  assert.equal((await operate(location, call)).outcome, 'conflict');
  version = '"1"';
  assert.equal((await operate(location, call)).outcome, 'unknown');
  version = '"2"';
  last = call.key;
  value = 'new';
  assert.equal((await operate(location, call)).outcome, 'applied');
  assert.equal(writes, 1);
});
