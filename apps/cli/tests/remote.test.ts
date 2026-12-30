import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';

import { parseJson } from '@sacty/contracts/json';

import { RemoteClient } from '../src/remote/client.js';
import { detail, id, task } from './extra/support.js';
import { output, refused, start } from './support.js';

const access = 'synthetic-test-regular-access';
const operator = 'synthetic-test-operator-access';

interface Call {
  method?: string;
  url?: string;
  access?: string;
  admin?: string | string[];
  key?: string | string[];
  body: unknown;
}

interface Answer {
  status?: number;
  location?: string;
  body: unknown;
}

interface Remote {
  url: string;
  calls: Call[];
  env: NodeJS.ProcessEnv;
}

/** A real server, so that the tests also show what was not sent. */
async function remote(t: TestContext, answer: (call: Call) => Answer): Promise<Remote> {
  const calls: Call[] = [];
  const server = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
      const text = Buffer.concat(chunks).toString();
      const { method, url, headers } = request;
      const call: Call = {
        method,
        url,
        access: headers.authorization,
        admin: headers['x-kouba-admin'],
        key: headers['idempotency-key'],
        body: text === '' ? undefined : parseJson(text),
      };
      calls.push(call);
      const { status = 200, location, body } = answer(call);
      if (location !== undefined) response.setHeader('Location', location);
      response.statusCode = status;
      response.end(typeof body === 'string' ? body : JSON.stringify(body));
    })();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  process.env.SACTY_TEST_ACCESS = access;
  process.env.SACTY_TEST_OPERATOR = operator;
  t.after(() => {
    delete process.env.SACTY_TEST_ACCESS;
    delete process.env.SACTY_TEST_OPERATOR;
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const env = {
    SACTY_V2_SERVER: url,
    SACTY_V2_ACCESS_REF: 'env:SACTY_TEST_ACCESS',
    SACTY_V2_ADMIN_REF: 'env:SACTY_TEST_OPERATOR',
  };
  return { url, calls, env };
}

test('commands for a service never use anything of this machine', async (t) => {
  const row = { id, title: '出庫' };
  const { calls, env } = await remote(t, ({ method, url }) => {
    if (method === 'POST') return { body: task({ created_by: { id: '1', name: '山田', source: 'oidc' } }) };
    return { body: url === '/api/tasks' ? [row] : detail() };
  });
  const settings = { env, input: '本文' };

  assert.deepEqual(parseJson(await output(['list'], {}, settings)), [row]);
  assert.deepEqual(parseJson(await output(['show', id], {}, settings)), detail());
  await output(['catalog'], {}, settings);
  await output(['context', 'base'], {}, settings);
  await output(['survey', 'app'], {}, settings);
  const created = start(
    ['create', '-project', 'app', '-title', '残数', '-body', '-', '-key', 'k1'],
    {},
    settings,
  );
  await created.done;
  assert.ok(created.output.endsWith('作成者　山田（1）\n'), created.output);
  assert.equal(created.opened.length, 0);
  await output(['cancel', id, '-rev', '3'], {}, settings);

  assert.deepEqual(
    calls.map(({ method, url }) => `${method} ${url}`),
    [
      'GET /api/tasks',
      `GET /api/tasks/${id}`,
      'GET /api/catalog',
      'GET /api/contexts/base',
      'GET /api/projects/app/survey',
      'POST /api/tasks',
      `POST /api/tasks/${id}/actions`,
    ],
  );
  assert.ok(calls.every((call) => call.access === `Bearer ${access}` && call.admin === undefined));
  // The service identifies the creator. A local name would only pretend to.
  assert.deepEqual(calls[5].body, { project: 'app', title: '残数', request: '本文' });
  assert.equal(calls[5].key, 'k1');
  assert.deepEqual(calls[6].body, { kind: 'cancel', revision: 3 });
});

test('the administrative token is limited to proposals', async (t) => {
  const { calls, env } = await remote(t, () => ({ body: { url: 'https://github.com/example/app/pull/1' } }));
  const knowledge = ['knowledge', id, '-rev', '1', '-layer', 'app', '-name', 'ui'];
  await output(knowledge, {}, { env });
  const edit = [
    'context-edit',
    '-name',
    'base',
    '-layer',
    'app',
    '-file',
    'rules/a.md',
    '-commit',
    'b'.repeat(40),
  ];
  await output(edit, {}, { env, input: '棚で数える' });
  assert.deepEqual(
    calls.map(({ url, admin }) => [url, admin]),
    [
      [`/api/admin/tasks/${id}/knowledge`, operator],
      ['/api/admin/context-edit', operator],
    ],
  );
  await refused(start(knowledge, {}, { env: { ...env, SACTY_V2_ADMIN_REF: '' } }).done, /-admin-ref/);
  const unset = { ...env, SACTY_V2_ADMIN_REF: 'env:SACTY_TEST_UNSET' };
  await refused(start(knowledge, {}, { env: unset }).done, /認証情報を取得できません/);
  assert.equal(calls.length, 2);
});

test('a redirect never receives a token', async (t) => {
  const target = await remote(t, () => ({ body: {} }));
  const { env } = await remote(t, () => ({ status: 302, location: `${target.url}/api/catalog`, body: '' }));
  await refused(start(['catalog'], {}, { env }).done, /HTTP 302/);
  assert.equal(target.calls.length, 0);
});

test('only the service explains a failure', async (t) => {
  let answer: Answer = { status: 409, body: { error: '内容が更新されました' } };
  const { env } = await remote(t, () => answer);
  await refused(start(['catalog'], {}, { env }).done, /^内容が更新されました$/);
  answer = { status: 502, body: '<html>internal address</html>' };
  await refused(start(['catalog'], {}, { env }).done, /^遠隔サービスから HTTP 502 が返りました/);
  answer = { body: '{"a":1,"a":2}' };
  await refused(start(['catalog'], {}, { env }).done, /応答を確認できません/);
  answer = { body: 'x'.repeat(17 * 1024 * 1024) };
  await refused(start(['catalog'], {}, { env }).done, /応答が大きすぎます/);
  const stopped = start(['catalog'], {}, { env, signal: AbortSignal.abort() });
  await assert.rejects(stopped.done, { name: 'AbortError' });
});

test('unsupported operations and unsafe names send nothing', async (t) => {
  const { calls, env } = await remote(t, () => ({ body: {} }));
  for (const args of [
    ...['serve', 'check', 'work', 'manager', 'unknown'].map((name) => [name]),
    ...['replan', 'decisions', 'logs', 'history', 'diff', 'patch'].map((name) => [name, id]),
    ['page-preview', id, '-target', 'guide'],
    ['artifact', `${id}@2`],
  ]) {
    const started = start(args, {}, { env });
    await refused(started.done, /遠隔 CLI では使えない/, args.join(' '));
    assert.equal(started.launched.length, 0);
  }
  for (const kind of ['publish', 'reconcile']) {
    const recipient = [kind, id, '-rev', '1', '-docker-gh', 'worker:dev'];
    await refused(start(recipient, {}, { env }).done, /遠隔操作では -docker-gh/);
  }
  await refused(start(['learn', id, '-rev', '1', '-ref', 'check-1', '-key', ''], {}, { env }).done, /-key/);
  await refused(start(['pause', id], {}, { env }).done, /-rev N/);
  await refused(start(['context', '../admin'], {}, { env }).done, /名前を確認/);
  await refused(start(['context'], {}, { env }).done, /規約名/);
  await refused(start(['create', '-title', '残数'], {}, { env }).done, /-project/);
  const key = ['create', '-project', 'app', '-title', '残数', '-key', '在庫'];
  await refused(start(key, {}, { env }).done, /-key/);
  assert.equal(calls.length, 0);
});

test('the tokens need a protected connection', async () => {
  const secret = async (): Promise<string> => access;
  const options = { accessRef: 'env:A', adminRef: '', identityRef: '' };
  for (const server of [
    'http://example.org',
    'https://example.org/path',
    'https://user@example.org',
    'ftp://localhost',
    'localhost:4780',
  ]) {
    await refused(RemoteClient.connect({ ...options, server }, secret), /オリジン/, server);
  }
  await refused(
    RemoteClient.connect({ ...options, server: 'https://example.org', accessRef: '' }, secret),
    /-access-ref/,
  );
  await RemoteClient.connect({ ...options, server: 'https://example.org/' }, secret);
});
