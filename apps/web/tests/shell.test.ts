import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  attentionOrder,
  conditionNote,
  connectionSummary,
  creatorKey,
  creatorOptions,
  creatorTitle,
  emptyNote,
  groupRows,
  initialQuery,
  isMine,
  nextAttention,
  projectOptions,
  rangeNote,
  referencesChanged,
  relativeTime,
  settleQuery,
  visibleRows,
} from '../src/features/shell/model';
import { taskFromSearch } from '../src/features/shell/route';
import {
  findAccess,
  guardApi,
  keyFromHash,
  nextSession,
  type Access,
  type Session,
} from '../src/features/shell/session';
import { groupOf, guideOf } from '../src/features/shell/standing';
import { createConsoleStore, type StoreOptions } from '../src/features/shell/store';
import { TaskList } from '../src/features/shell/task-list';
import { ApiError, type Api, type RequestOptions } from '../src/lib/api';
import { listLimit, olderPath, withLatest, withOlder } from '../src/lib/tasks';
import type { Catalog, Creator, Detail, Standing, TaskRow } from '../src/lib/types';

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

/** 成功も失敗もしない通信。中断にだけ応える。 */
const hang: Reply = (options) =>
  new Promise((_, reject) => {
    options?.signal?.addEventListener('abort', () => reject(options.signal?.reason));
  });

/** 終わりを待てない取得で、届いた応答の処理だけを済ませる。 */
const flush = () => new Promise((resolve) => setImmediate(resolve));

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

test('プロジェクト、状態、作成者、検索で絞り込み、確認待ちから区分ごとに並べる', () => {
  const rows = [
    row('a', { updated: 4, created_by: me }),
    row('b', { updated: 1, state: 'ready', created_by: other }),
    row('c', { updated: 3, state: 'published', issue: 42, project: 'web' }),
    row('d', { updated: 2, state: 'blocked', created_by: me }),
  ];
  const shown = (patch: Partial<typeof initialQuery>) =>
    ids(visibleRows(rows, { ...initialQuery, ...patch }, me));
  assert.deepEqual(shown({}), ['a', 'c', 'd', 'b']);
  assert.deepEqual(shown({ sort: 'oldest' }), ['b', 'd', 'c', 'a']);
  assert.deepEqual(shown({ project: 'web' }), ['c']);
  assert.deepEqual(shown({ creator: 'mine' }), ['a', 'd']);
  assert.deepEqual(shown({ creator: creatorKey(other) }), ['b']);
  assert.deepEqual(shown({ creator: 'none' }), ['c']);
  assert.deepEqual(shown({ term: ' #42 ' }), ['c']);
  assert.deepEqual(shown({ term: '利用者 b' }), ['b']);
  assert.deepEqual(shown({ filter: 'active' }), ['a']);
  assert.deepEqual(
    groupRows(visibleRows(rows, initialQuery, me), initialQuery).map((item) => [item.group, ids(item.rows)]),
    [
      ['attention', ['d', 'b']],
      ['active', ['a']],
      ['result', ['c']],
    ],
  );
});

test('確認待ちが空でも区分を残し、読み込んでいない範囲があれば「ない」と言い切らない', () => {
  const groupsOf = (query: typeof initialQuery) => groupRows([], query).map(({ group }) => group);
  assert.deepEqual(groupsOf(initialQuery), ['attention']);
  assert.deepEqual(groupsOf({ ...initialQuery, filter: 'closed' }), ['closed']);
  assert.deepEqual(groupsOf({ ...initialQuery, term: '在庫' }), []);

  assert.match(emptyNote(initialQuery, 'attention', true), /^確認が必要な依頼がありません/);
  assert.match(emptyNote(initialQuery, 'attention', false), /^読み込んだ範囲には、/);
  assert.match(emptyNote({ ...initialQuery, term: '在庫' }, null, false), /^読み込んだ範囲には、条件に合う/);
  assert.equal(rangeNote(3, null), 'すべての依頼 3 件を読み込みました。');
  assert.match(rangeNote(500, 0), /^件数と検索の対象は、.* 以降に更新された 500 件だけです。$/);
});

test('狭い画面で畳む条件は、変えたものだけを言葉で示す', () => {
  const creators = creatorOptions([row('a', { created_by: other }), row('b')], me);
  const note = (patch: Partial<typeof initialQuery>) => conditionNote({ ...initialQuery, ...patch }, creators);
  assert.equal(note({ term: '在庫', project: 'web', filter: 'active' }), '');
  assert.equal(note({ creator: creatorKey(other) }), '作成者 利用者 B');
  assert.equal(note({ creator: 'none', sort: 'oldest' }), '作成者 記録なし、古い順');
});

test('次の確認は今の依頼の後ろから順に選び、ほかになければ出さない', () => {
  const rows = [row('a', { state: 'ready' }), row('b'), row('c', { state: 'proposal' })];
  assert.equal(nextAttention(rows, 'a')?.id, 'c');
  assert.equal(nextAttention(rows, 'c')?.id, 'a');
  assert.equal(nextAttention(rows, 'b')?.id, 'a');
  assert.equal(nextAttention(rows.slice(0, 2), 'a'), null);
});

test('回答した依頼が進行中に移っても、開いたときの並びで次の確認へ進む', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id, index) => row(id, { state: 'ready', updated: 9 - index }));
  const order = attentionOrder([], [a, b, c, d], 'b');
  // 回答すると、区分だけでなく更新の順も変わる。
  const answered = row('b', { updated: 20 });
  const after = [answered, a, c, d];
  assert.equal(attentionOrder(order, after, 'b'), order);
  assert.equal(nextAttention(after, 'b', order)?.id, 'c');
  // 次だった依頼が片付いたか、条件から外れていたら、その次へ進む。
  assert.equal(nextAttention([answered, a, d], 'b', order)?.id, 'd');
  assert.equal(nextAttention(after, 'd', order)?.id, 'a');

  // 一覧に戻ったら、次に開いたときの並びを使う。
  const home = attentionOrder(order, after, null);
  assert.deepEqual(home, []);
  assert.equal(attentionOrder(home, after, null), home);
  assert.deepEqual(attentionOrder(home, after, 'c'), ['a', 'c', 'd']);
});

test('登録を外したプロジェクトも選べ、依頼がなくなった作成者の絞り込みは外す', () => {
  const catalog = { projects: { stock: {} }, registered: { web: {} } } as unknown as Catalog;
  const options = projectOptions(catalog, [row('a', { project: 'old' }), row('b')], 'gone');
  assert.deepEqual(
    options.map(({ value }) => value),
    ['stock', 'web', 'gone', 'old'],
  );
  const query = { ...initialQuery, creator: creatorKey(other), project: 'web' };
  assert.equal(settleQuery(query, [row('a', { created_by: other })], me), query);
  assert.deepEqual(settleQuery(query, [row('a')], me), { ...query, creator: 'all' });
});

test('作成者の候補は認証元まで見て区別し、同名には ID を添える', () => {
  const twin: Creator = { id: 'u3', name: other.name, source: 'oidc' };
  const local: Creator = { ...me, source: 'local' };
  const rows = [me, other, twin, local].map((created_by, index) => row(String(index), { created_by }));
  const options = creatorOptions([...rows, row('old')], me);
  assert.deepEqual(
    options.map(({ label }) => label),
    ['全員', '自分（利用者 A）', '利用者 A', '利用者 B（u2）', '利用者 B（u3）', '記録なし'],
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

const standing = (group: string, code: string) => ({ group, code }) as Standing;

test('状態と時刻を読みやすい言葉にする', () => {
  const working = (patch: Partial<TaskRow>) =>
    guideOf(row('a', { standing: standing('active', 'working'), ...patch })).status;
  assert.equal(working({}), '実装中です');
  assert.equal(working({ stage: 'replan' }), '分担の見直し中です');
  assert.equal(working({ stage: 'choose' }), '処理を進めています');
  assert.equal(working({ state: 'queued' }), '開始を待っています');
  assert.equal(relativeTime(10_000, 0), 'たった今');
  assert.equal(relativeTime(0, 5 * 60_000), '5分前');
  assert.equal(relativeTime(0, 3 * 3_600_000), '3時間前');
  const date = (year: number) => new Date(year, 2, 4).getTime();
  assert.equal(relativeTime(date(2025), date(2026)), '2025/3/4');
});

test('サービスが返した区分に従い、状況と次にすることを示す', () => {
  const cases: [string, string, RegExp, string][] = [
    ['attention', 'question', /回答を待っています/, '質問に回答する'],
    ['attention', 'pull_changed', /発行した版と違います/, 'PR の変更を確認する'],
    ['attention', 'pull_fix', /まだ入っていません/, '修正するかを決める'],
    ['active', 'pull_fix', /まだ入っていません/, '今は操作不要'],
    ['active', 'pull_reviewing', /自動でレビュー/, '今は操作不要'],
    ['attention', 'previous_merged', /前の版でマージ済み.*今回の修正は入っていません/, '新しい依頼で続ける'],
    ['active', 'previous_merged', /前の版でマージ済み.*この PR には入りません/, '今は操作不要'],
    // レビューの指摘がなくても届くので、指摘があるとは言い切らない。
    ['attention', 'pull_attention', /指摘か、.*確かめていない投稿/, '指摘と投稿を確認する'],
    ['closed', 'pull_closed', /マージされずに閉じられました/, '記録を見る'],
    ['closed', 'canceled', /取り消しました/, '記録を見る'],
    ['result', 'merged', /マージを確認しました/, '記録を見る'],
    ['result', 'published', /マージされたかは確認していません/, '記録を見る'],
  ];
  for (const [group, code, status, next] of cases) {
    // 状態からの推測より、区分を優先する。
    const shown = row('a', { state: 'published', standing: standing(group, code) });
    assert.equal(groupOf(shown), group);
    assert.match(guideOf(shown).status, status);
    assert.equal(guideOf(shown).next, next);
  }
  const outputs: TaskRow['outputs'] = [{ ref: 'a@1', kind: 'research' }];
  const result = row('a', { state: 'delivered', outputs, standing: standing('result', 'delivered') });
  assert.equal(guideOf(result).status, '調査が届きました');
});

test('更新後の PR は、待つ理由と次の行動を残したまま、初回と見分けられる', () => {
  const shown = (group: string, code: string, patch: Partial<TaskRow> = {}) =>
    guideOf(row('a', { state: 'published', pr_first: true, standing: standing(group, code), ...patch }));
  const onVersion = ['ci_failed', 'pull_attention', 'review_incomplete', 'pull_undrafted', 'pull_unreviewed'];
  const afterReview = ['posts_unconfirmed', 'ci_pending', 'ci_unknown', 'ci_none', 'pull_ready'];
  for (const code of [...onVersion, ...afterReview]) {
    const first = shown('attention', code);
    const updated = shown('attention', code, { pr_updated: true });
    assert.deepEqual(updated, { ...first, status: `更新後の PR です。${first.status}` }, code);
    // 印がないだけでは、初回とは分からない。
    assert.doesNotMatch(first.status, /更新後|初回/, code);
  }
  // 採用しなかった指摘が残ることもある。
  for (const code of afterReview) assert.match(shown('attention', code).status, /要対応の指摘は/, code);

  // 未反映や照合不能などの注意と、人を待たない行には添えない。
  const others: [string, string][] = [
    ['attention', 'pull_fix'],
    ['active', 'pull_fix'],
    ['attention', 'pull_unconfirmed'],
    ['attention', 'pull_changed'],
    ['attention', 'held'],
    ['attention', 'future'],
    ['active', 'pull_created'],
    ['active', 'pull_reviewing'],
    ['result', 'merged'],
    ['closed', 'pull_closed'],
  ];
  for (const [group, code] of others) {
    assert.deepEqual(shown(group, code, { pr_updated: true }), shown(group, code), code);
  }
});

test('知らない理由と区分を、成功や知っている状態に見せない', () => {
  for (const code of ['future', 'constructor']) {
    const shown = (group: string) => guideOf(row('a', { standing: standing(group, code) })).status;
    assert.deepEqual(
      [shown('attention'), shown('active'), shown('result'), shown('closed')],
      ['確認が必要です', '処理を進めています', '処理が終わりました', '終了しました'],
    );
  }
  assert.equal(groupOf(row('a', { standing: standing('archived', 'delivered') })), 'attention');
  for (const stage of ['audit', 'constructor']) {
    assert.equal(guideOf(row('a', { stage: stage as TaskRow['stage'] })).status, '処理を進めています');
  }
});

test('区分を返さない前の版のサービスでは、状態だけで言えることに絞る', () => {
  const pull = { pr_first: true } as const;
  const cases: [Partial<TaskRow>, string, string][] = [
    [{ state: 'running' }, 'active', '今は操作不要'],
    [{ state: 'proposal' }, 'attention', '提案を判断する'],
    [{ state: 'ready' }, 'attention', '差分を確認する'],
    [{ state: 'published' }, 'result', '記録を見る'],
    [{ state: 'canceled' }, 'closed', '記録を見る'],
    [{ state: 'blocked' }, 'attention', '依頼を開いて確認する'],
    [{ state: 'archived' as TaskRow['state'] }, 'attention', '依頼を開いて確認する'],
    [{ state: 'constructor' as TaskRow['state'] }, 'attention', '依頼を開いて確認する'],
    // PR で承認する依頼は、マージだけを完了とし、画面での承認を勧めない。
    [{ ...pull, state: 'ready' }, 'attention', '依頼を開いて確認する'],
    [{ ...pull, state: 'published', pr_status: 'open' }, 'attention', '依頼を開いて確認する'],
    [{ ...pull, state: 'published', pr_status: 'merged' }, 'result', '記録を見る'],
  ];
  for (const [patch, group, next] of cases) {
    const shown = row('a', patch);
    assert.deepEqual([groupOf(shown), guideOf(shown).next], [group, next], JSON.stringify(patch));
  }
});

function list(rows: TaskRow[], patch: Partial<Parameters<typeof TaskList>[0]> = {}): string {
  const nothing = () => {};
  return renderToStaticMarkup(
    createElement(TaskList, {
      rows,
      damaged: [],
      me,
      query: initialQuery,
      until: null,
      older: { loading: false, message: '' },
      concurrency: 2,
      now: 1,
      searchRef: null,
      onQuery: nothing,
      onOpen: nothing,
      onRefresh: nothing,
      onOlder: nothing,
      onCancelOlder: nothing,
      ...patch,
    }),
  );
}

test('一覧の行は、題名、プロジェクト、作成者、状況、次にすることを示し、直リンクになる', () => {
  const html = list([row('a', { state: 'proposal', created_by: me }), row('b', { state: 'canceled' })]);
  for (const text of ['依頼 a', 'stock', '利用者 A', '（自分）', '提案が届きました', '提案を判断する'])
    assert.ok(html.includes(text), text);
  assert.match(html, /<a href="\?task=a" data-task="a" class="task-row /);
  assert.match(html, /作成者の記録なし/);
  assert.match(html, /<h1[^>]*>依頼の一覧<\/h1>/);
});

test('読み込みが途中なら、件数の範囲と続きの操作を、どの区分よりも前に 1 回だけ示す', () => {
  const rows = [row('a'), row('b', { state: 'ready' }), row('c', { state: 'canceled' })];
  const partial = list(rows, { until: 1 });
  assert.equal(partial.split('件数と検索の対象は').length, 2);
  assert.equal(partial.split('id="older"').length, 2);
  assert.ok(partial.indexOf('id="older"') < partial.indexOf('id="task-list"'));
  assert.match(partial, /まだ読み込んでいない古い依頼があります/);

  const whole = list(rows);
  assert.doesNotMatch(whole, /件数と検索の対象は|id="older"|まだ読み込んでいない/);
  assert.ok(whole.indexOf('すべての依頼 3 件') > whole.indexOf('id="task-list"'));
  // 最後まで読み込んだ直後は、押した場所に結果を残す。
  const finished = list(rows, { older: { loading: false, message: 'さらに 1 件を読み込みました。' } });
  assert.ok(finished.indexOf('さらに 1 件を読み込みました。') < finished.indexOf('id="task-list"'));
  // 「読み込む」のボタンが消えた後は、結果がフォーカスを受け取る。
  assert.match(finished, /<p id="older-status"[^>]* tabindex="-1">さらに 1 件/);
});

test('終了の区分には、取り消しと、マージせずに閉じた PR の両方が入ると示す', () => {
  const closed = list([row('a', { standing: standing('closed', 'pull_closed') })]);
  assert.match(closed, /終了<\/h2>.*取り消しと、マージせずに閉じた PR/);
  assert.doesNotMatch(list([row('a')]), /取り消しと、マージせずに閉じた PR/);
});

test('状態の絞り込みは常に出し、作成者と並び順は、畳んでいても変えたことと戻し方を示す', () => {
  const rows = [row('a', { created_by: me }), row('b', { created_by: other })];
  const plain = list(rows);
  for (const filter of ['all', 'attention', 'active', 'result', 'closed'])
    assert.ok(plain.includes(`data-filter="${filter}"`), filter);
  assert.match(plain, /id="conditions"[^>]*aria-expanded="false"|aria-expanded="false"[^>]*id="conditions"/);
  assert.match(plain, /name="creator".*全員.*name="sort".*新しい順/);
  assert.doesNotMatch(plain, /条件を解除/);
  const narrowed = list(rows, { query: { ...initialQuery, creator: creatorKey(other), sort: 'oldest' } });
  assert.match(narrowed, /作成者 利用者 B、古い順で表示中.*条件を解除/);
});

test('PR 方式の印は、差分を作る工程から付け、調査で終わり得る依頼と従来の方式には付けない', () => {
  const marked = (patch: Partial<TaskRow>) => list([row('a', patch)]).includes('PR 方式');
  assert.equal(marked({ pr_first: true }), true);
  assert.equal(marked({ pr_first: true, stage: 'plan', state: 'proposal' }), true);
  assert.equal(marked({ pr_first: true, stage: 'respond' }), false);
  assert.equal(marked({ pr_first: true, state: 'canceled' }), false);
  assert.equal(marked({}), false);
  // PR の状況を示す行には、同じことを重ねない。
  for (const code of ['pull_ready', 'ci_pending', 'pull_undrafted', 'previous_merged']) {
    const shown = { pr_first: true, state: 'published', standing: standing('attention', code) } as const;
    assert.equal(marked(shown), false, code);
  }
});

test('参照元の成果が変わったときだけ、詳細を古いとみなす', () => {
  const before = [row('a'), row('b', { outputs: [{ ref: 'b@1', kind: 'research' }] })];
  const after = [row('a'), row('b', { outputs: [{ ref: 'b@2', kind: 'research' }] })];
  assert.equal(referencesChanged(detail('a', 1, ['b@1']), before, after), true);
  assert.equal(referencesChanged(detail('a', 1, ['b@1']), before, [...before].reverse()), false);
  assert.equal(referencesChanged(detail('a'), before, after), false);
});

// 更新が新しい順の一覧。first 件目から count 件を返す。
const page = (first: number, count: number): TaskRow[] =>
  Array.from({ length: count }, (_, index) => {
    const updated = 10_000 - first - index;
    return row(`t${updated}`, { updated });
  });

test('一覧が上限に届かなければすべてとみなし、届けば続きの位置を覚える', () => {
  assert.deepEqual(withLatest(null, page(0, 3)), { entries: page(0, 3), next: null });
  const range = withLatest(null, page(0, listLimit));
  assert.deepEqual(range.next, { updated: 9_501, id: 't9501' });
  assert.equal(olderPath({ updated: 1, id: 'a&b' }), '/api/older-tasks?updated=1&id=a%26b');
});

test('古い依頼と押し出された依頼を残し、1 件ごとに新しい版を使う', () => {
  const first = withLatest(null, page(0, listLimit));
  const older = withOlder(first, { rows: page(listLimit, 2), next: { updated: 1, id: 'z' } });
  assert.equal(older.entries.length, listLimit + 2);

  // 読み込んだ古い依頼が更新されて先頭に来ると、一覧の末尾が 1 件押し出される。
  const moved = row('t9499', { updated: 20_000, revision: 2 });
  const latest = withLatest(older, [moved, ...page(0, listLimit - 1)]);
  assert.equal(latest.entries.length, listLimit + 2);
  assert.deepEqual([latest.entries[0], latest.next], [moved, older.next]);

  // 続きの応答が古くても、先に届いた新しい版を戻さない。
  const late = withOlder(latest, { rows: [row('t9499', { updated: 9_499 })] });
  assert.deepEqual([late.entries[0], late.entries.length, late.next], [moved, listLimit + 2, null]);
});

test('前の一覧と 1 件も重ならなければ、つながっているように見せず読み直す', () => {
  const range = withOlder(withLatest(null, page(1_000, listLimit)), { rows: page(1_500, 5) });
  const latest = withLatest(range, page(0, listLimit));
  assert.deepEqual([latest.entries.length, latest.next], [listLimit, { updated: 9_501, id: 't9501' }]);
});

test('最初の接続で一覧と利用者を取得し、依頼を勝手に開かない', async () => {
  const { store, calls } = setup({ '/api/tasks': () => [row('a'), row('b', { state: 'ready' })] });
  await store.sync(true);
  const state = store.getState();
  assert.deepEqual([state.connection, state.selected, state.composing], ['online', null, false]);
  assert.equal(state.me?.name, me.name);
  assert.ok(!calls.some((path) => path.startsWith('/api/tasks/')));
});

test('断られた依頼の確かめ直しでは設定まで読み直し、読めなければ読めたと伝えない', async () => {
  const { store, routes } = setup({ '/api/tasks': () => [row('a')] });
  assert.equal(await store.reread(), true);
  routes['/api/catalog'] = () => ({ concurrency: 3 });
  assert.equal(await store.reread(), true);
  assert.equal(store.getState().catalog?.concurrency, 3);

  routes['/api/catalog'] = () => Promise.reject(new ApiError(503, '接続できません'));
  assert.equal(await store.reread(), false);
  assert.equal(store.getState().catalog?.concurrency, 3);
  store.stop();
  assert.equal(await store.reread(), false);
});

test('古い依頼は求めたときに 1 回分だけ読み、失敗しても一覧を残す', async () => {
  const path = olderPath({ updated: 9_501, id: 't9501' });
  const { store, calls, routes } = setup({ '/api/tasks': () => page(0, listLimit) });
  await store.sync(true);
  assert.equal(store.getState().until, 9_501);

  await store.loadOlder();
  assert.deepEqual(store.getState().older, { loading: false, message: '見つかりません' });
  assert.equal(store.getState().rows.length, listLimit);

  routes[path] = () => ({ rows: page(listLimit, 2) });
  await store.loadOlder();
  assert.deepEqual([store.getState().rows.length, store.getState().until], [listLimit + 2, null]);
  await store.sync();
  await store.loadOlder();
  assert.equal(store.getState().rows.length, listLimit + 2);
  assert.equal(calls.filter((item) => item.startsWith('/api/older-tasks')).length, 2);
});

test('古い依頼の読み込みを中断した後と、一覧を読み直した後の応答は使わない', async () => {
  const path = olderPath({ updated: 9_501, id: 't9501' });
  const slow = deferred<{ rows: TaskRow[] }>();
  const { store, routes } = setup({ '/api/tasks': () => page(0, listLimit), [path]: () => slow.promise });
  await store.sync(true);
  const stopped = store.loadOlder();
  assert.equal(store.getState().older.loading, true);
  store.cancelOlder();
  const loading = store.loadOlder();
  // 待っている間に、前の一覧と重ならない一覧へ替わる。
  routes['/api/tasks'] = () => page(-1_000, listLimit);
  await store.sync();
  slow.resolve({ rows: page(listLimit, 2) });
  await Promise.all([stopped, loading]);
  const { older, rows, until } = store.getState();
  assert.deepEqual([rows.length, until, older.loading], [listLimit, 10_501, false]);
  assert.match(older.message, /もう一度/);
});

test('一覧を待つ間に読み込んだ新しい版は戻さず、その後に頼んだ一覧なら、戻った版も受け取る', async () => {
  const slow = deferred<TaskRow[]>();
  const { store, routes } = setup({
    '/api/tasks': () => page(0, listLimit),
    [olderPath({ updated: 9_501, id: 't9501' })]: () => ({
      rows: [row('t9499', { updated: 20_000, revision: 2 })],
    }),
  });
  await store.sync(true);
  const revision = () => store.getState().rows.find(({ id }) => id === 't9499')?.revision;
  const earlier = [row('t9499', { updated: 19_000 }), ...page(0, listLimit - 1)];

  routes['/api/tasks'] = () => slow.promise;
  const running = store.sync();
  await store.loadOlder();
  slow.resolve(earlier);
  await running;
  assert.equal(revision(), 2);

  routes['/api/tasks'] = () => earlier;
  await store.sync();
  assert.equal(revision(), 1);
});

test('詳細を待つ間に状況だけが変わっても、詳細と比べて取り直す', async () => {
  const publishing = standing('active', 'publishing');
  const unconfirmed = standing('attention', 'publish_unconfirmed');
  const slow = deferred<Detail>();
  const { store, calls, routes } = setup(
    { '/api/tasks': () => [row('a', { standing: publishing })], '/api/tasks/a': () => slow.promise },
    { initial: 'a' },
  );
  void store.sync(true);
  await flush();
  routes['/api/tasks'] = () => [row('a', { standing: unconfirmed })];
  void store.sync();
  await flush();
  slow.resolve({ ...detail('a'), standing: publishing });
  await flush();

  routes['/api/tasks/a'] = () => ({ ...detail('a'), standing: unconfirmed });
  await store.sync();
  assert.deepEqual(store.getState().detail?.standing, unconfirmed);
  await store.sync();
  assert.equal(calls.filter((path) => path === '/api/tasks/a').length, 2);
});

test('版が同じでも、状況だけが変わったら詳細を取り直す', async () => {
  const listed = (code: string) => [row('a', { standing: standing('active', code) })];
  const { store, calls, routes } = setup(
    { '/api/tasks': () => listed('publishing'), '/api/tasks/a': () => detail('a') },
    { initial: 'a' },
  );
  await store.sync(true);
  await store.sync();
  const read = () => calls.filter((path) => path === '/api/tasks/a').length;
  assert.equal(read(), 1);
  routes['/api/tasks'] = () => listed('publish_unconfirmed');
  await store.sync();
  await store.sync();
  assert.equal(read(), 2);
});

test('保存内容が壊れたタスクは分けて示し、ほかの依頼を使い続ける', async () => {
  const broken = { id: 'x', state: 'running', revision: 1, created: 1, updated: 9, damaged: 'x の破損' };
  const { store, routes } = setup({ '/api/tasks': () => [broken, row('a')] });
  await store.sync(true);
  const state = store.getState();
  assert.deepEqual([state.connection, ids(state.rows)], ['online', ['a']]);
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

test('一覧と詳細が古い版を返し続けたときだけ受け取り、その後は取得を繰り返さない', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 });
  let listed = 5;
  let revision = 5;
  const { store, calls } = setup(
    {
      '/api/tasks': () => [row('a', { revision: listed })],
      '/api/tasks/a': () => detail('a', revision),
    },
    { initial: 'a' },
  );
  const shown = () => store.getState().detail?.task.revision;
  await store.sync(true);

  // 詳細だけが古い間は、どれだけ続いても使わない。
  revision = 4;
  await store.sync(true);
  t.mock.timers.tick(60_000);
  await store.sync(true);
  assert.equal(shown(), 5);

  listed = 4;
  await store.sync();
  t.mock.timers.tick(9_999);
  await store.sync();
  assert.equal(shown(), 5);
  t.mock.timers.tick(1);
  await store.sync();
  assert.equal(shown(), 4);

  const { length } = calls.filter((path) => path === '/api/tasks/a');
  await store.sync();
  assert.equal(calls.filter((path) => path === '/api/tasks/a').length, length);
});

test('応答が止まったら内容が古いと示し、求められたらすぐに取り直す', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 });
  const { store, calls, routes } = setup({ '/api/tasks': () => [row('a')] });
  const lists = () => calls.filter((path) => path === '/api/tasks').length;
  await store.sync(true);

  routes['/api/tasks'] = hang;
  void store.sync();
  t.mock.timers.tick(9_999);
  assert.equal(store.getState().connection, 'online');
  t.mock.timers.tick(1);
  const { connection, lastSeen, notice, rows } = store.getState();
  assert.deepEqual([connection, lastSeen, ids(rows)], ['offline', 1_000, ['a']]);
  assert.match(notice, /^応答がありません/);
  // 定期取得は、止まった通信に重ねない。
  void store.sync();
  assert.equal(lists(), 2);

  routes['/api/tasks'] = () => [row('b')];
  await store.sync(true);
  assert.deepEqual([store.getState().connection, ids(store.getState().rows)], ['online', ['b']]);
  assert.equal(lists(), 3);

  // 止まったと分かる前に求められた更新も、同じ通信をいつまでも待たない。
  routes['/api/tasks'] = hang;
  void store.sync();
  const asked = store.sync(true);
  routes['/api/tasks'] = () => [row('c')];
  assert.equal(lists(), 4);
  t.mock.timers.tick(10_000);
  await asked;
  assert.deepEqual([store.getState().connection, ids(store.getState().rows)], ['online', ['c']]);
});

test('応答が止まったままなら中断して次の定期取得に任せ、終了後は何も示さない', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 });
  const { store, routes } = setup({ '/api/tasks': () => [row('a')] });
  await store.sync(true);
  routes['/api/tasks'] = hang;
  const waiting = store.sync();
  t.mock.timers.tick(60_000);
  await waiting;
  assert.equal(store.getState().connection, 'offline');
  routes['/api/tasks'] = () => [row('b')];
  await store.sync();
  assert.deepEqual([store.getState().connection, ids(store.getState().rows)], ['online', ['b']]);

  routes['/api/tasks'] = hang;
  const last = store.sync();
  store.stop();
  t.mock.timers.tick(60_000);
  await last;
  assert.equal(store.getState().connection, 'online');
});

test('詳細の応答が止まっても一覧は取り続け、詳細を読み直せる', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 });
  const { store, calls, routes } = setup(
    { '/api/tasks': () => [row('a')], '/api/tasks/a': hang },
    { initial: 'a' },
  );
  void store.sync(true);
  await flush();
  routes['/api/tasks'] = () => [row('a'), row('b')];
  void store.sync();
  await flush();
  assert.deepEqual(ids(store.getState().rows), ['a', 'b']);
  t.mock.timers.tick(10_000);
  assert.equal(store.getState().connection, 'online');
  assert.match(store.getState().detailError, /^応答がありません/);
  assert.equal(calls.filter((path) => path === '/api/tasks/a').length, 1);

  routes['/api/tasks/a'] = () => detail('a');
  await store.sync(true);
  assert.deepEqual([store.getState().detailError, store.getState().detail?.task.id], ['', 'a']);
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
  const { store } = setup(
    { '/api/tasks': () => [row('a')], '/api/tasks/a': () => detail('a') },
    { initial: 'a' },
  );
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
  const { store, events, routes } = setup(
    { '/api/tasks': () => [row('a')], '/api/tasks/a': () => detail('a') },
    { initial: 'a' },
  );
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
  const { store, events, routes } = setup(
    { '/api/tasks': () => [row('a')], '/api/tasks/a': () => detail('a') },
    { initial: 'a' },
  );
  await store.sync(true);
  assert.equal(store.getState().detail?.task.id, 'a');
  routes['/api/me'] = () => other;
  await store.sync(true);
  assert.deepEqual(events, ['利用者の変更']);
  assert.equal(store.getState().detail, null);
  assert.deepEqual(store.getState().rows, []);
});

test('ログインでは定期取得のたびに利用者を確かめ、替わったら何も表示しない', async () => {
  const { store, events, calls, routes } = setup(
    { '/api/tasks': () => [row('a')], '/api/tasks/a': () => detail('a') },
    { login: me, initial: 'a' },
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

test('開けない依頼は理由を示したままにし、別の依頼に替えず、求められたときだけ読み直す', async () => {
  const { store, calls, routes } = setup({ '/api/tasks': () => [row('a')] }, { initial: 'gone' });
  await store.sync(true);
  await store.sync();
  const { detailError, detailGone, selected } = store.getState();
  assert.deepEqual([selected, detailGone, detailError], ['gone', true, '見つかりません']);
  assert.equal(calls.filter((path) => path === '/api/tasks/gone').length, 1);

  routes['/api/tasks/gone'] = () => detail('gone');
  await store.sync(true);
  assert.deepEqual([store.getState().detailGone, store.getState().detail?.task.id], [false, 'gone']);

  // 見られなくなった依頼の内容は残さない。
  routes['/api/tasks/gone'] = () => Promise.reject(new ApiError(403, '見られません'));
  await store.sync(true);
  assert.deepEqual([store.getState().detail, store.getState().detailError], [null, '見られません']);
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
  await store.select(null);
  assert.deepEqual([store.getState().composing, store.getState().detail], [false, null]);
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
