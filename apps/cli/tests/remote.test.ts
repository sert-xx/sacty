import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';

import { parseJson } from '@sacty/contracts/json';
import type { Detail } from '@sacty/contracts/task';

import { row } from '../src/extra/output.js';
import { RemoteClient } from '../src/remote/client.js';
import { detail, id, task } from './extra/support.js';
import { includes, output, refused, start } from './support.js';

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
  /** Whether it carries the mark that the service gives to its own explanations. */
  marked?: boolean;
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
      const { status = 200, location, marked, body } = answer(call);
      if (location !== undefined) response.setHeader('Location', location);
      if (marked) response.setHeader('X-Sacty-Error', '1');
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
  const listed = { id, title: '出庫' };
  const { calls, env } = await remote(t, ({ method, url }) => {
    if (method === 'POST') return { body: task({ created_by: { id: '1', name: '山田', source: 'oidc' } }) };
    return { body: url === '/api/tasks' ? [listed] : detail() };
  });
  const settings = { env, input: '本文' };

  assert.deepEqual(parseJson(await output(['list'], {}, settings)), [listed]);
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
  // The service identifies whoever creates or cancels a task. A local name would only pretend to.
  assert.deepEqual(calls[5].body, { project: 'app', title: '残数', request: '本文' });
  assert.equal(calls[5].key, 'k1');
  assert.deepEqual(calls[6].body, { kind: 'cancel', revision: 3 });
});

test('a person who can approve from afar is told what the fetched paths leave open', async (t) => {
  const candidate = { id: 'c', digest: 'd'.repeat(64), paths: ['src/a'], added: 2, deleted: 1, summary: '' };
  // The JSON also has the paths that may change, which are not all that was fetched.
  const input = { ...task().input, allowed_paths: ['src'] };
  const narrowed = task({ state: 'ready', stage: 'decide', candidate, input, source_paths: ['src', 'test'] });
  const ready = detail({ task: narrowed, actions: ['accept', 'revise'] });
  let shown = ready;
  const { env } = await remote(t, () => ({ body: shown }));
  const remarks = async (next: Detail, ...globals: string[]): Promise<string> => {
    shown = next;
    const started = start([...globals, 'show', id], {}, { env });
    await started.done;
    // Whatever a person is told, other programs read the same as before.
    assert.equal(started.output, `${JSON.stringify(next, undefined, 2)}\n`);
    return started.remarks;
  };

  const note = `${row('取得範囲の外', '利用や影響は未確認です（範囲は JSON の task.source_paths）')}\n`;
  assert.equal(await remarks(ready), note);
  const history = [{ revision: 4, at: 0, kind: 'revise', detail: '修正を依頼しました。単位も表示' }];
  const revised = { summary: '修正依頼（r4）の後の変更', changed: ['src/a'] };
  assert.equal(await remarks({ ...ready, history, revised }), note);

  assert.equal(await remarks(ready, '-json'), '');
  const { source_paths, ...whole } = narrowed;
  const others: Detail[] = [
    // A limit for the changes alone hides nothing from the agents.
    { ...ready, task: whole },
    detail({ task: task({ source_paths, state: 'proposal', stage: 'plan' }), actions: ['approve', 'revise'] }),
    detail({ task: task({ source_paths }) }),
    { ...ready, task: { ...narrowed, state: 'approved' }, actions: ['revise', 'publish'] },
    { ...ready, source_warning: '停止中' },
  ];
  for (const other of others) assert.equal(await remarks(other), '');
});

test('a change that is decided on GitHub is not approved from afar either', async (t) => {
  const published_url = 'https://github.com/example/app/pull/7';
  const stored = task({
    state: 'published',
    stage: 'decide',
    github: 'example/app',
    pr_first: true,
    pr_status: 'open',
    published_url,
  });
  const shown = detail({ task: stored, actions: ['reconcile'] });
  const { calls, env } = await remote(t, () => ({ body: shown }));
  await refused(start(['accept', id, '-rev', '5'], {}, { env }).done, /^PR 方式の依頼のため、.*pull\/7$/);
  assert.deepEqual(
    calls.map(({ method, url }) => `${method} ${url}`),
    [`GET /api/tasks/${id}`],
  );

  const started = start(['show', id], {}, { env });
  await started.done;
  assert.deepEqual(parseJson(started.output), shown);
  includes(started.remarks, [
    row('納品方式', 'PR 方式', 'example/app'),
    row('差分の承認先', 'GitHub の PR'),
    row('PR の照合結果', 'マージ待ち'),
    row('照合', `reconcile ${id} -rev 5`),
  ]);
});

test('the review of a pull request is explained from afar, apart from the unchanged JSON', async (t) => {
  const pr_head = 'e'.repeat(40);
  const stored = task({
    state: 'published',
    stage: 'decide',
    github: 'example/app',
    pr_first: true,
    pr_head,
    pr_status: 'open',
    published_url: 'https://github.com/example/app/pull/7',
    pr_review: {
      head: pr_head,
      round: 1,
      phase: 'attention',
      summary: '単位を\u001b[2J決めてください',
      seen: [],
      comments: [],
      ci: 'pending',
    },
  });
  const shown = detail({ task: stored, actions: ['reconcile'] });
  const { env } = await remote(t, () => ({ body: shown }));
  const started = start(['show', id], {}, { env });
  await started.done;
  assert.deepEqual(parseJson(started.output), shown);
  includes(started.remarks, [
    row('PR のレビュー', '人の判断待ち', 'この版で 1 回目'),
    row('  要点', '単位を\ufffd[2J決めてください'),
  ]);
  assert.ok(!started.remarks.includes('\u001b'));
});

test('a remote request keeps what selects the work, and is repeated unchanged', async (t) => {
  const { calls, env } = await remote(t, () => ({ body: task() }));
  const issue_url = 'https://github.com/example/warehouse/issues/42';
  const preview = 'c'.repeat(64);
  const args = ['create', '-project', 'app', '-target', 'web', '-issue', issue_url];
  for (let count = 0; count < 2; count++) {
    await output([...args, '-preview', preview, '-key', 'k1'], {}, { env });
  }
  const sent = { key: 'k1', body: { project: 'app', target: 'web', issue_url, preview } };
  assert.deepEqual(
    calls.map(({ key, body }) => ({ key, body })),
    [sent, sent],
  );
});

test('a remote survey sends the chosen target and backend, and never one that could change the call', async (t) => {
  const report = { commit: 'c', files: 1, bytes: 2, tests: 0 };
  const { calls, env } = await remote(t, ({ url = '' }) =>
    url.endsWith('/survey')
      ? { status: 400, body: { error: '対象が 2 件あります。web、api から選んでください' } }
      : { body: report },
  );
  await refused(start(['survey', 'stock'], {}, { env }).done, /web、api/);
  const chosen = await output(['survey', 'stock', '-target', 'web'], {}, { env });
  assert.deepEqual(parseJson(chosen), { target: 'web', ...report });
  for (const target of ['', '../admin', 'web&target=api']) {
    const started = start(['survey', 'stock', '-target', target], {}, { env });
    await refused(started.done, /-target には|名前を確認/, target);
  }
  await refused(start(['survey', 'stock', '-backend', 'a&target=api'], {}, { env }).done, /名前を確認/);
  await output(['survey', 'stock', '-backend', 'cluster'], {}, { env });
  await output(['survey', 'stock', '-target', 'web', '-backend', 'cluster'], {}, { env });
  assert.deepEqual(
    calls.map(({ url }) => url),
    [
      '/api/projects/stock/survey',
      '/api/projects/stock/survey?target=web',
      '/api/projects/stock/survey?backend=cluster',
      '/api/projects/stock/survey?target=web&backend=cluster',
    ],
  );
});

test('projects of a service are shown like those of this machine', async (t) => {
  const url = 'https://github.com/example/context.git';
  const checked = { at: 0, title: '在庫管理', commit: 'b'.repeat(40) };
  const fault = { code: 'invalid', message: 'URL を確認してください' };
  const registered = { stock: { url, checked }, broken: { fault } };
  const definition = {
    name: '在庫管理',
    context: { format: 'kouba', path: '.' },
    base_environment: 'sacty-base',
    targets: {},
  };
  const version = { name: 'stock', url, ref: '', commit: 'c', digest: 'e' };
  const context = { digest: 'd', stages: {}, versions: [version] };
  const seal = 'f'.repeat(64);
  let recipients: unknown = [
    { provider: 'codex', auth: 'subscription' },
    { provider: 'claude', auth: 'api-key' },
  ];
  const fixed = { url, commit: 'b'.repeat(40), digest: 'a', definition };
  const preview = { ...fixed, preview: seal, recipients, context };
  const { calls, env } = await remote(t, ({ url: path = '' }) => {
    if (path === '/api/catalog') {
      return { body: { projects: { app: { preview: seal } }, registered, recipients } };
    }
    if (path === '/api/projects/stock/preview') return { body: preview };
    if (path.startsWith('/api/contexts/')) return { body: context };
    return { status: 503, body: { error: 'Git に接続できません' } };
  });

  const list = await output(['projects'], {}, { env });
  includes(list, [
    'app     運用設定で定義',
    'broken  使えません　URL を確認してください',
    `stock   ${row(url, '')}`,
    '在庫管理@bbbbbbbbbbbb',
  ]);
  const shown = await output(['projects', 'stock'], {}, { env });
  includes(shown, ['在庫管理（stock）', row('確認値', seal)]);
  for (const text of [list, shown]) {
    includes(text, [
      row('AI の送信先', 'まず Codex（OpenAI、定額契約）'),
      'Claude Code（Anthropic、API キー）に引き継ぐことがあります',
    ]);
  }
  includes(await output(['projects', 'stock', '-context'], {}, { env }), ['新しい依頼で使う規約　d']);
  // One that cannot be read keeps nobody from the others.
  await refused(start(['projects', 'broken'], {}, { env }).done, /^Git に接続できません$/);
  await refused(start(['projects', '../admin'], {}, { env }).done, /プロジェクト名/);
  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.url}`),
    [
      'GET /api/catalog',
      'GET /api/projects/stock/preview',
      'GET /api/contexts/stock?project=stock',
      'GET /api/projects/broken/preview',
    ],
  );

  // What only the screens repeat in a request does not change the rows of the list.
  const rows = JSON.parse(await output(['-json', 'projects'], {}, { env })) as { name: string }[];
  assert.deepEqual(
    rows.find(({ name }) => name === 'app'),
    { name: 'app', registered: false },
  );

  // An earlier service does not tell, so nothing is claimed.
  recipients = undefined;
  assert.ok(!(await output(['projects'], {}, { env })).includes('AI の送信先'));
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

test('a change of a project goes through the service with nothing but the edit', async (t) => {
  const url = 'https://github.com/example/stock-context.git';
  const base = 'a'.repeat(64);
  const settings = {
    url,
    commit: 'b'.repeat(40),
    digest: base,
    branch: 'main',
    files: { project: 'version: 1\nname: 在庫\n' },
    history: [],
    proposals: [],
  };
  const preview = 'c'.repeat(64);
  const proposal = { url: 'https://github.com/example/stock-context/pull/7', state: 'open', reference: 'c' };
  let answer: Answer = { body: { proposal } };
  const { calls, env } = await remote(t, ({ method }) => (method === 'GET' ? { body: settings } : answer));
  const draft = await output(['project-edit', 'stock', '-draft'], {}, { env });
  const input = draft.replace('reason: ""', 'reason: 表示名を直す');
  const send = ['project-edit', 'stock', '-preview', preview];
  includes(await output(send, {}, { env, input }), [proposal.url, 'マージ待ち']);
  const target = '/api/admin/projects/stock/settings';
  // Neither the local person nor a destination is sent.
  const edit = { base, files: settings.files, reason: '表示名を直す', preview };
  assert.deepEqual(
    calls.map(({ method, url, admin, body }) => [method, url, admin, body]),
    [
      ['GET', target, operator, undefined],
      ['POST', target, operator, edit],
    ],
  );

  // Only a refusal of the service itself is certain to have made nothing.
  const unknown = /PR ができているかは/;
  answer = { status: 409, marked: true, body: { error: '設定が更新されました' } };
  await refused(start(send, {}, { env, input }).done, /^設定が更新されました\n今回は PR を作っていません/);
  answer = { status: 400, marked: true, body: { error: '許可がありません' } };
  await refused(start(send, {}, { env, input }).done, /^許可がありません$/);
  answer = { status: 503, marked: true, body: { error: '結果を確認できません' } };
  await refused(start(send, {}, { env, input }).done, unknown);
  answer = { status: 409, body: '<html>proxy</html>' };
  await refused(start(send, {}, { env, input }).done, unknown);

  const sent = calls.length;
  const secret = input.replace('name: 在庫', 'password: synthetic-value');
  await refused(start(send, {}, { env, input: secret }).done, /認証情報と見られる値/);
  await refused(start(send, {}, { env: { ...env, SACTY_V2_ADMIN_REF: '' }, input }).done, /-admin-ref/);
  assert.equal(calls.length, sent);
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
