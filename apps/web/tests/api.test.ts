import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { ApiError, createApi, createLoginApi, fetchLogin, userChanged } from '../src/lib/api';
import type { ActionInput, Creator, NewTaskInput, Task, TaskRow } from '../src/lib/types';

const token = 'test-operator-token-000000';
const admin = 'test-manager-token-000000';
const user: Creator = { id: 'person-a', name: '利用者 A', source: 'oidc' };

interface Call {
  url: string;
  init: RequestInit;
  headers: Headers;
}

const originalFetch = globalThis.fetch;
const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
let calls: Call[] = [];

function openAt(address: string): void {
  Object.defineProperty(globalThis, 'location', { value: new URL(address), configurable: true });
}

function reply(respond: () => Response | Promise<Response>): void {
  globalThis.fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init, headers: new Headers(init.headers) });
    return respond();
  };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
}

// サーバーが自分の説明に付ける印。中継の応答にはない。
const mark = { 'X-Sacty-Error': '1' };
const refusal = (error: unknown, status: number): Response => json({ error }, status, mark);

function html(status: number, headers: Record<string, string> = {}): Response {
  return new Response('<h1>upstream 10.0.0.1</h1>', {
    status,
    headers: { 'Content-Type': 'text/html', ...headers },
  });
}

// ブラウザが転送を止めたときの応答。Response の引数では作れない。
function stoppedRedirect(): Response {
  return Object.defineProperty(new Response(null), 'type', { value: 'opaqueredirect' });
}

/** ログインした接続先として開き、利用者の確認とそれ以外で応答を分ける。 */
function openWithLogin(identify: () => Response | Promise<Response>, respond = () => json({ id: 'a1' })): void {
  openAt('https://console.example.test/');
  reply(() => (calls.at(-1)?.url.endsWith('/api/me') ? identify() : respond()));
}

const sentPaths = () => calls.map(({ url }) => new URL(url).pathname);

function onlyCall(): Call {
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.ok(call);
  return call;
}

async function rejected(work: Promise<unknown>): Promise<ApiError> {
  const error: unknown = await work.then(
    () => '失敗するはずの要求が成功しました',
    (reason: unknown) => reason,
  );
  assert.ok(error instanceof ApiError, String(error));
  return error;
}

beforeEach(() => {
  calls = [];
  openAt('http://127.0.0.1:8080/?task=abc');
  reply(() => json([]));
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalLocation) Object.defineProperty(globalThis, 'location', originalLocation);
  else Reflect.deleteProperty(globalThis, 'location');
});

test('ローカルでは Bearer で認証し、一覧をそのまま返す', async () => {
  const rows: TaskRow[] = [
    {
      id: 'a1',
      title: '残数の表示',
      project: 'stock',
      issue: 0,
      stage: 'implement',
      state: 'running',
      updated: 1,
      revision: 3,
      demo: false,
      backend: 'docker',
      mode: 'quick',
      has_plan: false,
      reworks: 0,
      created_by: { id: 'u1', name: '担当者', source: 'local' },
    },
  ];
  reply(() => json(rows));

  assert.deepEqual(await createApi(token).get<TaskRow[]>('/api/tasks'), rows);

  const { url, init, headers } = onlyCall();
  assert.equal(url, 'http://127.0.0.1:8080/api/tasks');
  assert.equal(headers.get('Authorization'), `Bearer ${token}`);
  assert.equal(headers.has('X-Kouba-Token'), false);
  assert.equal(init.method, undefined);
  assert.equal(init.body, undefined);
  assert.equal(init.redirect, 'error');
  assert.equal(init.cache, 'no-store');
});

test('HTTPS の入口では Authorization を使わない', async () => {
  openAt('https://console.example.test/');
  await createApi(token).get('/api/catalog');

  const { url, headers } = onlyCall();
  assert.equal(url, 'https://console.example.test/api/catalog');
  assert.equal(headers.get('X-Kouba-Token'), token);
  assert.equal(headers.has('Authorization'), false);
});

test('依頼は JSON と冪等キーを送り、未指定の項目を省く', async () => {
  const input: NewTaskInput = { project: 'stock', title: '残数', mode: 'ask', lenses: undefined };
  reply(() => json({ id: 'a1' }, 201));

  const task = await createApi(token).post<Task>('/api/tasks', input, { key: 'request-1' });

  assert.equal(task.id, 'a1');
  const { init, headers } = onlyCall();
  assert.equal(init.method, 'POST');
  assert.equal(headers.get('Content-Type'), 'application/json');
  assert.equal(headers.get('Idempotency-Key'), 'request-1');
  assert.deepEqual(JSON.parse(String(init.body)), { project: 'stock', title: '残数', mode: 'ask' });
});

test('POST の Origin が null になる mode を指定しない', async () => {
  await createApi(token).post('/api/tasks', {});
  assert.equal(onlyCall().init.mode, undefined);
});

test('管理トークンは管理用の API にだけ送る', async () => {
  const api = createApi(token);
  await api.get('/api/admin/contexts/default', { admin });
  await api.get('/api/tasks', { admin });

  const sent = calls.map(({ headers }) => headers.get('X-Kouba-Admin'));
  assert.deepEqual(sent, [admin, null]);
});

test('同一オリジンの /api/ 以外には何も送らない', async () => {
  const api = createApi(token);
  const paths = [
    'https://example.test/api/tasks',
    '//example.test/api/tasks',
    'api/tasks',
    '/app.js',
    '/api/../app.js',
    '/api/tasks/%2e%2e/%2e%2e/app.js',
    '/api/tasks/..',
    '/api\\tasks',
    '/api/tasks\\..\\..\\app.js',
    '/api/tasks#part',
  ];
  for (const path of paths) assert.equal((await rejected(api.get(path))).status, 0, path);
  assert.equal(calls.length, 0);
});

test('符号化した識別子と検索条件は変えずに送る', async () => {
  const path = `/api/artifacts/${encodeURIComponent('a1@3')}?project=${encodeURIComponent('a/b')}`;
  await createApi(token).get(path);
  assert.equal(onlyCall().url, `http://127.0.0.1:8080${path}`);
});

test('暗号化されていない外部のホストへ資格情報を送らない', async () => {
  for (const address of ['http://console.example.test/', 'http://127.0.0.1.example.test/']) {
    openAt(address);
    assert.equal((await rejected(createApi(token).get('/api/tasks'))).status, 0);
  }
  assert.equal(calls.length, 0);

  for (const address of ['http://localhost:3000/', 'http://[::1]:3000/']) {
    openAt(address);
    await createApi(token).get('/api/tasks');
  }
  assert.equal(calls.length, 2);
});

test('トークンがないか不正なら、送信せず再接続を求める', async () => {
  for (const value of ['', ' ', 'line\nbreak', '秘密の合言葉']) {
    const error = await rejected(createApi(value).get('/api/tasks'));
    assert.equal(error.status, 401);
    if (value.trim()) assert.equal(error.message.includes(value), false);
  }
  const api = createApi(token);
  assert.equal((await rejected(api.get('/api/admin/contexts/a', { admin: '管理' }))).status, 403);
  assert.equal((await rejected(api.post('/api/tasks', {}, { key: '' }))).status, 0);
  assert.equal((await rejected(api.post('/api/tasks', {}, { key: 'a'.repeat(161) }))).status, 0);
  assert.equal(calls.length, 0);
});

test('サーバーの説明と状態を渡す', async () => {
  reply(() => refusal('現在の状態ではこの操作はできません', 409));
  const input: ActionInput = { kind: 'accept', revision: 1 };
  const error = await rejected(createApi(token).post<Task>('/api/tasks/a1/actions', input));
  assert.equal(error.status, 409);
  assert.equal(error.message, '現在の状態ではこの操作はできません');
});

test('連携先を確認できない 503 でも、サーバーの具体的な理由を渡す', async () => {
  const reason = '開いている Issue を指定してください';
  openWithLogin(
    () => json(user),
    () => refusal(reason, 503),
  );
  for (const api of [createApi(token), createLoginApi(user)]) {
    const error = await rejected(api.post<Task>('/api/tasks', { project: 'stock', issue: 4 }));
    assert.deepEqual([error.status, error.message], [503, reason]);
  }
});

test('中継の応答や資格情報を含む説明は表示しない', async () => {
  const internal = 'dial tcp 10.0.0.1:443';
  const type = { 'Content-Type': 'application/json' };
  const replies = [
    () => html(404),
    () => html(502),
    () => html(503),
    () => html(503, mark),
    ...[400, 401, 403, 404, 409, 500, 502, 503, 504].map((status) => () => json({ error: internal }, status)),
    () => json({ error: internal }, 503, { 'X-Sacty-Error': 'true' }),
    () => refusal(internal, 500),
    () => refusal(`rejected ${token}`, 400),
    () => refusal(`rejected ${token}`, 503),
    () => refusal({ detail: '10.0.0.1' }, 503),
    () => json(null, 503, mark),
    () => new Response(`{"error":"${internal}"`, { status: 503, headers: { ...type, ...mark } }),
  ];
  for (const respond of replies) {
    reply(respond);
    const error = await rejected(createApi(token).get('/api/tasks'));
    assert.equal(error.status, respond().status);
    assert.doesNotMatch(error.message, /10\.0\.0\.1|test-operator/);
    assert.notEqual(error.message, '');
  }
});

test('通信が切れたら元の例外を隠し、送信済みの可能性を伝える', async () => {
  reply(() => Promise.reject(new TypeError('connect ECONNREFUSED 10.0.0.1')));
  const api = createApi(token);
  const read = await rejected(api.get('/api/tasks'));
  const write = await rejected(api.post('/api/tasks', {}));

  assert.deepEqual([read.status, write.status], [0, 0]);
  assert.match(write.message, /処理済みの場合があります/);
  for (const error of [read, write]) {
    assert.doesNotMatch(error.message, /10\.0\.0\.1/);
    assert.equal(error.cause, undefined);
  }
  assert.equal(calls.length, 2, '自動で再送しない');
});

test('成功でも形式の違う応答や壊れた JSON は受け取らない', async () => {
  const api = createApi(token);
  reply(() => html(200));
  assert.equal((await rejected(api.get('/api/tasks'))).status, 0);
  assert.equal((await rejected(api.text('/api/tasks/a1/diff'))).status, 0);

  reply(() => new Response('{"id":', { headers: { 'Content-Type': 'application/json' } }));
  assert.equal((await rejected(api.post('/api/tasks', {}))).status, 0);
});

test('差分は文字列のまま返す', async () => {
  const patch = '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-<b>\n+{"a":1}\n';
  reply(() => new Response(patch, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }));
  assert.equal(await createApi(token).text('/api/tasks/a1/diff?digest=abc'), patch);
});

test('ログインした接続では Cookie だけで認証し、POST にだけ照合用の利用者を付ける', async () => {
  openWithLogin(() => json(user));
  const api = createLoginApi(user);
  await api.get('/api/tasks');
  await api.post('/api/tasks', { project: 'stock' }, { key: 'request-1' });
  await api.get('/api/admin/contexts/default', { admin });

  assert.deepEqual(sentPaths(), ['/api/tasks', '/api/me', '/api/tasks', '/api/admin/contexts/default']);
  assert.deepEqual(
    calls.map(({ headers }) => [...headers.keys()]),
    [
      ['accept'],
      ['accept'],
      ['accept', 'content-type', 'idempotency-key', 'if-sacty-actor'],
      ['accept', 'x-kouba-admin'],
    ],
  );
  assert.equal(calls[2]?.headers.get('If-Sacty-Actor'), user.id);
  for (const { init } of calls) {
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.redirect, 'manual');
  }
});

test('ログイン中の利用者が替わっていたら、前の人の依頼を送らない', async () => {
  openWithLogin(() => json({ ...user, id: 'person-b' }));
  const error = await rejected(createLoginApi(user).post('/api/tasks', { project: 'stock' }));
  assert.deepEqual([error.status, error.message], [401, userChanged]);
  assert.deepEqual(sentPaths(), ['/api/me']);

  openWithLogin(() => json({ ...user, name: '改名した利用者 A' }));
  assert.deepEqual(await createLoginApi(user).post('/api/tasks', {}), { id: 'a1' });
});

test('確認の直後に利用者が替わっても、画面の利用者を照合用に送り、拒否されたら画面を閉じる', async () => {
  let current = user;
  openWithLogin(
    () => {
      const confirmed = json(current);
      current = { ...user, id: 'person-b' };
      return confirmed;
    },
    () => {
      const matched = calls.at(-1)?.headers.get('If-Sacty-Actor') === current.id;
      return matched ? json({ id: 'a1' }) : json({ error: '利用者が一致しません' }, 412);
    },
  );
  const error = await rejected(createLoginApi(user).post('/api/admin/contexts/default', {}, { admin }));
  assert.deepEqual([error.status, error.message], [401, userChanged]);
  assert.deepEqual(sentPaths(), ['/api/me', '/api/admin/contexts/default'], '自動で再送しない');
  assert.equal(calls.at(-1)?.headers.get('If-Sacty-Actor'), user.id);
});

test('トークンの接続では、照合用の利用者を送らず、412 も読み替えない', async () => {
  for (const address of ['http://127.0.0.1:8080/', 'https://console.example.test/']) {
    calls = [];
    openAt(address);
    reply(() => json({}, 412));
    assert.equal((await rejected(createApi(token).post('/api/tasks', {}))).status, 412);
    assert.equal(onlyCall().headers.has('If-Sacty-Actor'), false);
  }
});

test('利用者を確認できなければ送信せず、処理済みの可能性がある失敗と区別する', async () => {
  for (const identify of [() => html(502), () => Promise.reject(new TypeError('failed'))]) {
    calls = [];
    openWithLogin(identify);
    const error = await rejected(createLoginApi(user).post('/api/tasks', {}));
    assert.equal(error.status, 412);
    assert.match(error.message, /送信していません/);
    assert.deepEqual(sentPaths(), ['/api/me']);
  }
});

test('ログイン切れを、通信の失敗やサーバーの拒否と区別する', async () => {
  const entry = () => json({ error: 'upstream 10.0.0.1' }, 403);
  for (const expired of [stoppedRedirect, () => html(401), () => html(403), () => json({}, 401), entry]) {
    openWithLogin(() => json(user), expired);
    const api = createLoginApi(user);
    const requests = [
      () => api.get('/api/tasks'),
      () => api.text('/api/tasks/a1/diff'),
      () => api.post('/api/tasks', {}),
    ];
    for (const request of requests) {
      const error = await rejected(request());
      assert.equal(error.status, 401);
      assert.match(error.message, /ログインの有効期限/);
    }
  }
  openWithLogin(
    () => json(user),
    () => refusal('規約管理用の認証が必要です', 403),
  );
  const refused = await rejected(createLoginApi(user).get('/api/admin/contexts/default'));
  assert.deepEqual([refused.status, refused.message], [403, '規約管理用の認証が必要です']);
});

test('ログインした本人と確認できる応答だけを受け取る', async () => {
  openWithLogin(() => json(user));
  assert.deepEqual(await fetchLogin(), user);

  const shared = { id: 'shared-token', name: '共有トークン', source: 'service' };
  const unsendable = ['利用者', 'a\nb'].map((id) => ({ ...user, id }));
  for (const body of [null, [], {}, shared, { ...user, id: '' }, { ...user, name: 1 }, ...unsendable]) {
    openWithLogin(() => json(body));
    assert.equal((await rejected(fetchLogin())).status, 401, JSON.stringify(body));
  }
});

test('中断した要求は失敗として表示する ApiError にしない', async () => {
  const controller = new AbortController();
  reply(() => {
    controller.abort();
    return Promise.reject(controller.signal.reason);
  });
  const { signal } = controller;
  await assert.rejects(createApi(token).get('/api/tasks', { signal }), { name: 'AbortError' });
  assert.equal(onlyCall().init.signal, signal);
});
