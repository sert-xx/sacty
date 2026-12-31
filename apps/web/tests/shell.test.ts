import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  connectionSummary,
  creatorKey,
  creatorOptions,
  creatorTitle,
  countRows,
  groupRows,
  initialQuery,
  isMine,
  referencesChanged,
  relativeTime,
  rowStatus,
  visibleRows,
} from '../src/features/shell/model';
import {
  findAccess,
  guardApi,
  keyFromHash,
  nextSession,
  taskFromSearch,
  type Access,
  type Session,
} from '../src/features/shell/session';
import { createConsoleStore, type StoreOptions } from '../src/features/shell/store';
import { TaskList } from '../src/features/shell/task-list';
import { ApiError, type Api, type RequestOptions } from '../src/lib/api';
import type { Creator, Detail, TaskRow } from '../src/lib/types';

const me: Creator = { id: 'u1', name: '利用者 A', source: 'oidc' };
const other: Creator = { id: 'u2', name: '利用者 B', source: 'oidc' };
const shared: Creator = { id: 'shared-token', name: '共有トークン', source: 'service' };

const byToken = (token: string): Access => ({ kind: 'token', token });
const byLogin = (user: Creator): Access => ({ kind: 'login', user });

function row(id: string, patch: Partial<TaskRow> = {}): TaskRow {
  return {
    id,
    title: `依頼 ${id}`,
    project: 'stock',
    issue: 0,
    stage: 'implement',
    state: 'running',
    updated: 1,
    revision: 1,
    demo: false,
    backend: 'docker',
    mode: 'ask',
    has_plan: false,
    reworks: 0,
    ...patch,
  };
}

// シェルが読む項目だけを持つ詳細。
function detail(id: string, revision = 1, from: string[] = []): Detail {
  return { task: { id, revision, input: { title: `依頼 ${id}`, from } } } as unknown as Detail;
}

const ids = (rows: TaskRow[]) => rows.map(({ id }) => id);

type Reply = (options?: RequestOptions) => unknown;

function fakeApi(routes: Record<string, Reply>) {
  const calls: string[] = [];
  async function get<T>(path: string, options?: RequestOptions): Promise<T> {
    calls.push(path);
    const reply = routes[path];
    if (!reply) throw new ApiError(404, '見つかりません');
    return (await reply(options)) as T;
  }
  const api: Api = {
    get,
    post: (path, _body, options) => get(path, options),
    text: (path, options) => get(path, options),
  };
  return { api, calls, routes };
}

function setup(routes: Record<string, Reply>, options: Partial<StoreOptions> = {}) {
  const fake = fakeApi({ '/api/catalog': () => ({ concurrency: 2 }), '/api/me': () => me, ...routes });
  const events: string[] = [];
  const store = createConsoleStore({
    api: fake.api,
    login: null,
    initial: null,
    wide: () => true,
    notify: (message) => events.push(`通知 ${message}`),
    onDenied: (message) => events.push(`拒否 ${message}`),
    onIdentityChange: () => events.push('利用者の変更'),
    ...options,
  });
  store.start();
  return { ...fake, store, events };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('起動時の URL からトークンだけを取り出す', () => {
  assert.deepEqual(keyFromHash('#key=abc%2B1'), { found: true, key: 'abc+1' });
  assert.deepEqual(keyFromHash('#key='), { found: true, key: '' });
  assert.deepEqual(keyFromHash('#section'), { found: false, key: '' });
  assert.equal(taskFromSearch('?task=a1b2'), 'a1b2');
  for (const search of ['', '?task=', '?task=..', '?task=a/b']) assert.equal(taskFromSearch(search), null);
});

test('接続が変わるたびに画面を作り直し、前の接続の通知は無視する', () => {
  let session: Session = nextSession({ phase: 'starting', epoch: 0 }, { type: 'open', access: byToken('one') });
  const first = session.epoch;
  assert.equal(nextSession(session, { type: 'open', access: byToken('one') }), session);

  session = nextSession(session, { type: 'open', access: byToken('two') });
  assert.notEqual(session.epoch, first);
  assert.equal(nextSession(session, { type: 'lock', epoch: first, message: '遅い 401' }), session);

  const renewed = nextSession(session, { type: 'renew', epoch: session.epoch });
  assert.deepEqual(renewed, { phase: 'open', access: byToken('two'), epoch: session.epoch + 1 });

  const locked = nextSession(renewed, { type: 'lock', epoch: renewed.epoch, message: '終了' });
  assert.deepEqual(locked, { phase: 'locked', epoch: renewed.epoch + 1, message: '終了', login: false });
});

test('ログインした利用者が替わったら別の接続にし、終了後は再ログインを案内する', () => {
  const session = nextSession({ phase: 'starting', epoch: 0 }, { type: 'open', access: byLogin(me) });
  const renamed = byLogin({ ...me, name: '改名した利用者 A' });
  assert.equal(nextSession(session, { type: 'open', access: renamed }), session);
  for (const access of [byLogin(other), byToken('one')]) {
    assert.deepEqual(nextSession(session, { type: 'open', access }), {
      phase: 'open',
      epoch: session.epoch + 1,
      access,
    });
  }
  const locked = nextSession(session, { type: 'lock', epoch: session.epoch, message: '期限切れ' });
  assert.deepEqual(locked, {
    phase: 'locked',
    epoch: session.epoch + 1,
    message: '期限切れ',
    login: true,
  });
});

test('HTTPS ではログインを先に確かめ、ローカルではトークンだけを使う', async () => {
  let asked = 0;
  const loggedIn = async () => {
    asked += 1;
    return me;
  };
  const refused = () => Promise.reject(new ApiError(401, '利用者を確認できません'));

  assert.deepEqual(await findAccess('one', false, loggedIn), { type: 'open', access: byToken('one') });
  assert.deepEqual(await findAccess('', false, loggedIn), { type: 'lock', message: '' });
  assert.equal(asked, 0);

  assert.deepEqual(await findAccess('one', true, loggedIn), { type: 'open', access: byLogin(me) });
  assert.deepEqual(await findAccess('one', true, refused), { type: 'open', access: byToken('one') });
  assert.deepEqual(await findAccess('', true, refused), { type: 'lock', message: '利用者を確認できません' });
});

test('子の操作の 401 は接続を切り、管理用の 403 では切らない', async () => {
  const denied: string[] = [];
  const reject = (status: number) => () => Promise.reject(new ApiError(status, `理由 ${status}`));
  const { api } = fakeApi({ '/api/a': reject(401), '/api/b': reject(403), '/api/c': () => 'ok' });
  const guarded = guardApi(api, (message) => denied.push(message));

  await assert.rejects(guarded.post('/api/a', {}), { status: 401 });
  await assert.rejects(guarded.get('/api/b'), { status: 403 });
  assert.equal(await guarded.text('/api/c'), 'ok');
  assert.deepEqual(denied, ['理由 401']);
});

test('状態、作成者、検索で絞り込み、確認が必要な順に並べる', () => {
  const rows = [
    row('a', { updated: 4, created_by: me }),
    row('b', { updated: 1, state: 'ready', created_by: other }),
    row('c', { updated: 3, state: 'published', issue: 42 }),
    row('d', { updated: 2, state: 'blocked', created_by: me }),
  ];
  assert.deepEqual(ids(visibleRows(rows, initialQuery, me)), ['d', 'b', 'a', 'c']);
  assert.deepEqual(ids(visibleRows(rows, { ...initialQuery, sort: 'newest' }, me)), ['a', 'c', 'd', 'b']);
  assert.deepEqual(ids(visibleRows(rows, { ...initialQuery, sort: 'oldest' }, me)), ['b', 'd', 'c', 'a']);
  assert.deepEqual(ids(visibleRows(rows, { ...initialQuery, creator: 'mine' }, me)), ['d', 'a']);
  assert.deepEqual(ids(visibleRows(rows, { ...initialQuery, creator: creatorKey(other) }, me)), ['b']);
  assert.deepEqual(ids(visibleRows(rows, { ...initialQuery, creator: 'none' }, me)), ['c']);
  assert.deepEqual(ids(visibleRows(rows, { ...initialQuery, term: ' #42 ' }, me)), ['c']);
  assert.deepEqual(ids(visibleRows(rows, { ...initialQuery, term: '利用者 b' }, me)), ['b']);
  assert.deepEqual(ids(visibleRows(rows, { ...initialQuery, filter: 'active' }, me)), ['a']);
  assert.deepEqual(countRows(rows), { all: 4, action: 2, active: 1 });
  assert.deepEqual(
    groupRows(visibleRows(rows, initialQuery, me), initialQuery).map(({ heading }) => heading),
    ['確認待ち', '進行中', 'その他'],
  );
});

test('作成者の候補は認証元まで見て区別し、同名には ID を添える', () => {
  const twin: Creator = { id: 'u3', name: other.name, source: 'oidc' };
  const local: Creator = { ...me, source: 'local' };
  const rows = [me, other, twin, local].map((created_by, index) => row(String(index), { created_by }));
  const options = creatorOptions([...rows, row('old')], me);
  assert.deepEqual(
    options.map(({ label }) => label),
    ['全員', '自分（利用者 A）', '利用者 A', '利用者 B（u2）', '利用者 B（u3）', '作成者の記録なし'],
  );
  assert.deepEqual(creatorOptions([row('a', { created_by: me })], null).at(-1)?.label, '利用者 A');
});

test('共有トークンの依頼を「自分」と表示しない', () => {
  const rows = [row('a', { created_by: shared }), row('b', { created_by: me })];
  assert.equal(isMine(rows[0], shared), false);
  assert.equal(isMine(rows[1], me), true);
  assert.deepEqual(
    creatorOptions(rows, shared).map(({ label }) => label),
    ['全員', '共有トークン', '利用者 A'],
  );
  assert.match(connectionSummary(shared), /利用者本人は確認していません/);
  assert.equal(connectionSummary(me), '利用者 A としてログインしています。');
});

test('長い識別子は先頭だけを、ログインした作成者に添える', () => {
  const person: Creator = { ...me, id: '0123456789abcdef' };
  assert.match(creatorTitle(person), /利用者 A（01234567）$/);
  assert.match(creatorTitle(shared), /共有トークン$/);
});

test('状態と時刻を読みやすい言葉にする', () => {
  assert.equal(rowStatus(row('a')).label, '実装中');
  assert.equal(rowStatus(row('a', { stage: 'replan' })).label, '分担の見直し中');
  assert.equal(rowStatus(row('a', { stage: 'choose' })).label, '進行中');
  const held = row('a', { state: 'ready', outputs: [{ ref: 'a@1', kind: 'trial', withdrawn: true }] });
  assert.equal(rowStatus(held).label, '納品停止中');
  assert.equal(relativeTime(10_000, 0), 'たった今');
  assert.equal(relativeTime(0, 5 * 60_000), '5分前');
  assert.equal(relativeTime(0, 3 * 3_600_000), '3時間前');
});

test('未知の状態と工程を、知っている状態に見せない', () => {
  const unknown = row('a', { state: 'archived' as TaskRow['state'] });
  assert.deepEqual(rowStatus(unknown), { label: 'archived', tone: 'quiet' });
  assert.deepEqual(countRows([unknown]), { all: 1, action: 0, active: 0 });
  assert.deepEqual(rowStatus(row('a', { state: 'constructor' as TaskRow['state'] })), {
    label: 'constructor',
    tone: 'quiet',
  });
  for (const stage of ['audit', 'constructor'])
    assert.equal(rowStatus(row('a', { stage: stage as TaskRow['stage'] })).label, '進行中');
});

test('PR で承認する依頼は、マージだけを完了とし、人の確認が要る段階を確認待ちに並べる', () => {
  const pull = (patch: Partial<TaskRow>) => row('a', { pr_first: true, stage: 'decide', ...patch });
  const lost = { code: 'publish_unconfirmed' };
  const future = 'reopened' as TaskRow['pr_status'];
  const trial = [{ ref: 'a@1', kind: 'trial', withdrawn: true }] as const;
  const cases: [Partial<TaskRow>, string, 'action' | 'active' | 'done'][] = [
    // 行では PR の作成と更新を見分けられないので、どちらとも書かない。
    [{ state: 'ready' }, 'PR への反映待ち', 'active'],
    [{ state: 'ready', problem: { code: 'publish' } }, 'PR に反映できず', 'action'],
    [{ state: 'ready', problem: { code: 'previous_merged' } }, '修正前の版がマージ済み', 'action'],
    [{ state: 'ready', outputs: [...trial] }, '納品停止中', 'action'],
    [{ state: 'publishing' }, 'PR に反映中', 'active'],
    [{ state: 'publishing', problem: lost }, '公開の結果が未確認', 'action'],
    [{ state: 'published' }, 'PR の確認待ち', 'action'],
    [{ state: 'published', pr_status: 'open' }, 'PR の確認待ち', 'action'],
    [{ state: 'published', pr_status: 'changed' }, 'PR の変更を確認', 'action'],
    [{ state: 'published', pr_status: 'closed' }, 'PR は未マージで終了', 'action'],
    [{ state: 'published', pr_status: future }, 'PR の状態を確認', 'action'],
    [{ state: 'published', pr_status: 'merged' }, 'マージ済み', 'done'],
    // 止めた版は、マージを促して見える開いた PR だけを言い換え、起きた事実は変えない。
    [{ state: 'published', pr_status: 'open', outputs: [...trial] }, '引き継ぎ停止中', 'action'],
    [{ state: 'published', pr_status: 'closed', outputs: [...trial] }, 'PR は未マージで終了', 'action'],
    [{ state: 'published', pr_status: 'merged', outputs: [...trial] }, 'マージ済み', 'done'],
    // 発行した版のレビュー中。修正に進むと pr_status がなくなり、今までの工程名に戻る。
    [{ state: 'queued', stage: 'observe', pr_status: 'open' }, 'PR をレビュー中', 'active'],
    [{ state: 'running', stage: 'decide', pr_status: 'open' }, 'PR をレビュー中', 'active'],
    [{ state: 'running', stage: 'implement' }, '実装中', 'active'],
  ];
  for (const [patch, label, tone] of cases) {
    const shown = pull(patch);
    assert.deepEqual(rowStatus(shown), { label, tone });
    const counts = { all: 1, action: tone === 'action' ? 1 : 0, active: tone === 'active' ? 1 : 0 };
    assert.deepEqual(countRows([shown]), counts, label);
  }

  // 従来の方式と、PR の項目を返さない前の版のサーバーでは、表示も数え方も変えない。
  const ordinary = [row('a', { state: 'ready' }), row('b', { state: 'published' })];
  assert.deepEqual(
    ordinary.map((item) => rowStatus(item).label),
    ['差分を確認', 'PR 作成済み'],
  );
  assert.deepEqual(countRows(ordinary), { all: 2, action: 1, active: 0 });
});

test('PR 方式の印は、差分を作る工程から付け、調査で終わり得る依頼と従来の方式には付けない', () => {
  const list = (item: TaskRow) =>
    renderToStaticMarkup(
      createElement(TaskList, {
        rows: [item],
        damaged: [],
        me,
        loaded: true,
        selected: null,
        concurrency: 2,
        query: initialQuery,
        now: 1,
        searchRef: null,
        onQuery: () => {},
        onSelect: () => {},
        onRefresh: () => {},
      }),
    );
  const marked = (patch: Partial<TaskRow>) => list(row('a', patch)).includes('PR 方式');
  assert.equal(marked({ pr_first: true }), true);
  assert.equal(marked({ pr_first: true, stage: 'plan', state: 'proposal' }), true);
  assert.equal(marked({ pr_first: true, stage: 'respond' }), false);
  assert.equal(marked({ pr_first: true, state: 'canceled' }), false);
  assert.equal(marked({}), false);
});

test('参照元の成果が変わったときだけ、詳細を古いとみなす', () => {
  const before = [row('a'), row('b', { outputs: [{ ref: 'b@1', kind: 'research' }] })];
  const after = [row('a'), row('b', { outputs: [{ ref: 'b@2', kind: 'research' }] })];
  assert.equal(referencesChanged(detail('a', 1, ['b@1']), before, after), true);
  assert.equal(referencesChanged(detail('a', 1, ['b@1']), before, [...before].reverse()), false);
  assert.equal(referencesChanged(detail('a'), before, after), false);
});

test('最初の接続で一覧、利用者、先頭の依頼を開く', async () => {
  const { store } = setup({
    '/api/tasks': () => [row('a'), row('b', { state: 'ready' })],
    '/api/tasks/b': () => detail('b'),
  });
  await store.sync(true);
  const state = store.getState();
  assert.deepEqual([state.connection, state.selected, state.detail?.task.id], ['online', 'b', 'b']);
  assert.equal(state.me?.name, me.name);
});

test('保存内容が壊れたタスクは分けて示し、ほかの依頼を使い続ける', async () => {
  const broken = { id: 'x', state: 'running', revision: 1, created: 1, updated: 9, damaged: 'x の破損' };
  const { store, routes } = setup({
    '/api/tasks': () => [broken, row('a')],
    '/api/tasks/a': () => detail('a'),
  });
  await store.sync(true);
  const state = store.getState();
  assert.deepEqual([state.connection, ids(state.rows), state.selected], ['online', ['a'], 'a']);
  assert.deepEqual(state.damaged, [broken]);

  await store.sync();
  assert.equal(store.getState().damaged, state.damaged);
  routes['/api/tasks'] = () => [row('a'), row('x')];
  await store.sync();
  assert.deepEqual([ids(store.getState().rows), store.getState().damaged], [['a', 'x'], []]);
});

test('壊れたタスクしかなくても、依頼がない画面とは扱わない', async () => {
  const broken = { id: 'x', state: 'queued', revision: 1, created: 1, updated: 1, damaged: 'x の破損' };
  const { store } = setup({ '/api/tasks': () => [broken] });
  await store.sync(true);
  assert.deepEqual([store.getState().selected, store.getState().composing], [null, false]);
});

test('利用者を取得できないサーバーでも一覧を使える', async () => {
  const { store } = setup({
    '/api/me': () => Promise.reject(new ApiError(404, 'なし')),
    '/api/tasks': () => [],
  });
  await store.sync(true);
  assert.equal(store.getState().connection, 'online');
  assert.equal(store.getState().me, null);
});

test('先に選んだ依頼の遅い応答で、今の依頼を上書きしない', async () => {
  const slow = deferred<Detail>();
  const { store } = setup({
    '/api/tasks/a': () => slow.promise,
    '/api/tasks/b': () => detail('b'),
  });
  const first = store.select('a');
  await store.select('b');
  slow.resolve(detail('a'));
  await first;
  assert.equal(store.getState().selected, 'b');
  assert.equal(store.getState().detail?.task.id, 'b');
});

test('表示中より古い版の応答は使わない', async () => {
  let revision = 5;
  const { store } = setup({ '/api/tasks/a': () => detail('a', revision) });
  await store.select('a');
  revision = 4;
  await store.select('a');
  assert.equal(store.getState().detail?.task.revision, 5);
});

test('取得中に頼まれた更新は、終わった後にもう一度行う', async () => {
  const slow = deferred<TaskRow[]>();
  const { store, calls, routes } = setup({ '/api/tasks': () => slow.promise });
  const running = store.sync();
  void store.sync(true);
  void store.sync(true);
  routes['/api/tasks'] = () => [];
  slow.resolve([]);
  await running;
  assert.equal(calls.filter((path) => path === '/api/tasks').length, 2);
});

test('内容が変わらない定期取得では、画面へ通知しない', async () => {
  const { store } = setup({ '/api/tasks': () => [row('a')], '/api/tasks/a': () => detail('a') });
  await store.sync(true);
  let changes = 0;
  store.subscribe(() => {
    changes += 1;
  });
  await store.sync();
  await store.sync(true);
  assert.equal(changes, 0);
});

test('通信が切れても内容を残し、認証を失ったら消す', async () => {
  const { store, events, routes } = setup({
    '/api/tasks': () => [row('a')],
    '/api/tasks/a': () => detail('a'),
  });
  await store.sync(true);

  routes['/api/tasks'] = () => Promise.reject(new ApiError(0, '切断'));
  await store.sync();
  assert.equal(store.getState().connection, 'offline');
  assert.equal(store.getState().detail?.task.id, 'a');
  assert.ok(store.getState().lastSeen);

  for (const status of [401, 403]) {
    routes['/api/tasks'] = () => [row('a')];
    await store.sync(true);
    routes['/api/tasks'] = () => Promise.reject(new ApiError(status, `理由 ${status}`));
    await store.sync();
    const { rows, detail: shown, selected, catalog, me: user } = store.getState();
    assert.deepEqual([rows, shown, selected, catalog, user], [[], null, null, null, null]);
    assert.equal(events.at(-1), `拒否 理由 ${status}`);
  }
});

test('同じトークンでも利用者が替わったら、前の内容を消す', async () => {
  const { store, events, routes } = setup({
    '/api/tasks': () => [row('a')],
    '/api/tasks/a': () => detail('a'),
  });
  await store.sync(true);
  routes['/api/me'] = () => other;
  await store.sync(true);
  assert.deepEqual(events, ['利用者の変更']);
  assert.equal(store.getState().detail, null);
  assert.deepEqual(store.getState().rows, []);
});

test('ログインでは定期取得のたびに利用者を確かめ、替わったら何も表示しない', async () => {
  const { store, events, calls, routes } = setup(
    { '/api/tasks': () => [row('a')], '/api/tasks/a': () => detail('a') },
    { login: me },
  );
  assert.equal(store.getState().me, me);
  await store.sync(true);
  await store.sync();
  assert.equal(calls.filter((path) => path === '/api/me').length, 2);

  routes['/api/me'] = () => other;
  routes['/api/tasks'] = () => [row('b')];
  await store.sync();
  assert.deepEqual(events, ['利用者の変更']);
  assert.deepEqual([store.getState().rows, store.getState().detail, store.getState().me], [[], null, null]);
});

test('ログインした利用者を確認できない間は、取得した一覧を使わない', async () => {
  const { store, events, routes } = setup(
    { '/api/tasks': () => [row('a')], '/api/tasks/a': () => detail('a') },
    { login: me },
  );
  await store.sync(true);
  routes['/api/tasks'] = () => [row('b')];
  routes['/api/me'] = () => Promise.reject(new ApiError(0, '切断'));
  await store.sync();
  assert.equal(store.getState().connection, 'offline');
  assert.deepEqual(ids(store.getState().rows), ['a']);

  routes['/api/me'] = () => shared;
  await store.sync();
  assert.match(events.at(-1) ?? '', /^拒否 ログイン中の利用者を確認できません/);
  assert.deepEqual(store.getState().rows, []);
});

test('URL の依頼がなければ知らせ、一覧の先頭を開く', async () => {
  const { store, events } = setup(
    { '/api/tasks': () => [row('a')], '/api/tasks/a': () => detail('a') },
    { initial: 'gone' },
  );
  await store.sync(true);
  assert.deepEqual(events, ['通知 見つかりません']);
  assert.equal(store.getState().selected, null);
  await store.sync();
  assert.equal(store.getState().detail?.task.id, 'a');
});

test('書き始めた最初の依頼を、後から届いた依頼で置き換えない', async () => {
  const { store, routes } = setup({ '/api/tasks': () => [], '/api/tasks/a': () => detail('a') });
  await store.sync(true);
  assert.equal(store.getState().composing, true);

  routes['/api/tasks'] = () => [row('a')];
  await store.sync();
  assert.deepEqual([store.getState().composing, store.getState().selected], [true, null]);

  await store.select('a');
  assert.deepEqual([store.getState().composing, store.getState().detail?.task.id], [false, 'a']);
});

test('狭い画面では自動で開かず、一覧から始める', async () => {
  const { store } = setup({ '/api/tasks': () => [row('a')] }, { wide: () => false });
  await store.sync(true);
  assert.deepEqual([store.getState().selected, store.getState().composing], [null, false]);
});

test('終了後に届いた応答を反映しない', async () => {
  const slow = deferred<TaskRow[]>();
  const { store } = setup({ '/api/tasks': () => slow.promise });
  const running = store.sync(true);
  store.stop();
  slow.resolve([row('a')]);
  await running;
  assert.equal(store.getState().loaded, false);
  assert.deepEqual(store.getState().rows, []);
});
