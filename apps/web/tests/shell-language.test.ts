import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  connectionSummary,
  creatorKey,
  creatorOptions,
  emptyNote,
  fullStamp,
  groupRows,
  initialQuery,
  pageTitle,
  rangeNote,
  relativeTime,
  settleQuery,
  shownNote,
  stamp,
  visibleRows,
} from '../src/features/shell/model';
import { findAccess, guardApi, reasonOf } from '../src/features/shell/session';
import { guideOf, showsPullMethod } from '../src/features/shell/standing';
import { createConsoleStore } from '../src/features/shell/store';
import { TaskList } from '../src/features/shell/task-list';
import { ApiError, type Api } from '../src/lib/api';
import { type Locale, setLanguage, text, type Text } from '../src/lib/locale';
import { listLimit, olderPath } from '../src/lib/tasks';
import type {
  Creator,
  DamagedTask,
  Detail,
  Standing,
  StandingCode,
  StandingGroup,
  TaskRow,
} from '../src/lib/types';

const languages: readonly Locale[] = ['ja', 'en'];
const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}、。（）「」\u3000]/u;

afterEach(() => setLanguage('ja'));

/** その言語で読んだ値。 */
function inLanguage<T>(locale: Locale, work: () => T): T {
  setLanguage(locale);
  return work();
}

const me: Creator = { id: 'u1', name: '佐藤', source: 'oidc' };
const other: Creator = { id: 'u2', name: '山田', source: 'oidc' };

function row(id: string, patch: Partial<TaskRow> = {}): TaskRow {
  return {
    id,
    title: '在庫の表示を直す',
    project: '倉庫',
    issue: 0,
    stage: 'implement',
    state: 'running',
    updated: 0,
    revision: 1,
    demo: false,
    backend: 'docker',
    mode: 'ask',
    has_plan: false,
    reworks: 0,
    ...patch,
  };
}

const standing = (group: StandingGroup, code: StandingCode): Standing => ({ group, code });

// 理由が増えたときに、この試験への書き忘れをコンパイルで見つける。
const codes = Object.keys({
  question: true,
  unmet: true,
  proposal: true,
  work_conditions: true,
  proposal_only: true,
  change_ready: true,
  needs_check: true,
  direction: true,
  failed: true,
  permission: true,
  cleanup: true,
  paused: true,
  held: true,
  publish_failed: true,
  publish_unconfirmed: true,
  page_unconfirmed: true,
  previous_merged: true,
  pull_unconfirmed: true,
  pull_changed: true,
  pull_closed: true,
  pull_fix: true,
  ci_failed: true,
  pull_attention: true,
  review_incomplete: true,
  pull_undrafted: true,
  pull_unreviewed: true,
  posts_unconfirmed: true,
  ci_pending: true,
  ci_unknown: true,
  ci_none: true,
  pull_ready: true,
  unknown: true,
  working: true,
  pull_created: true,
  pull_reviewing: true,
  revising: true,
  publishing: true,
  delivered: true,
  merged: true,
  approved: true,
  published: true,
  canceled: true,
} satisfies Record<StandingCode, true>) as StandingCode[];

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
      now: 5 * 60_000,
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

/** 原文のまま出る値を確かめて除く。残りに日本語があれば、訳していない製品の文。 */
function assertTranslated(html: string, data: string[]): void {
  for (const value of data) assert.ok(html.includes(value), `${value} がありません`);
  const rest = data.reduce((left, value) => left.replaceAll(value, ''), html);
  assert.doesNotMatch(rest, japanese);
}

test('英語の一覧に訳し残しがなく、題名、プロジェクト、人の名前、サーバーの文は変えない', () => {
  const damaged: DamagedTask = {
    id: 'x',
    state: 'running',
    revision: 1,
    created: 1,
    updated: 1,
    damaged: '保存内容が壊れています',
  };
  const rows = [
    row('a', { state: 'proposal', created_by: me, issue: 4 }),
    row('b', { created_by: other, pr_first: true }),
    row('c', { state: 'delivered', outputs: [{ ref: 'c@1', kind: 'research' }] }),
    row('d', { state: 'canceled' }),
  ];
  setLanguage('en');
  const html = list(rows, { damaged: [damaged], until: 1 });
  assertTranslated(html, ['在庫の表示を直す', '倉庫', '佐藤', '山田', '保存内容が壊れています']);
  for (const part of [
    '<h1 class="sr-only">Tasks</h1>',
    'Needs attention',
    'In progress',
    'Results',
    'Closed',
    'Created by 佐藤 (me)',
    'Creator not recorded',
    'Updated 5 min ago',
    'Via PR',
    'Decide on the plan',
    'Load older tasks',
  ])
    assert.ok(html.includes(part), part);

  const query = { ...initialQuery, creator: creatorKey(other), sort: 'oldest' } as const;
  const narrowed = list(rows, { query, until: 1, older: { loading: true, message: '' } });
  assertTranslated(narrowed, ['在庫の表示を直す', '倉庫', '佐藤', '山田']);
  assert.match(narrowed, /Creator: 山田 · Oldest first.*Reset options/);
  const none = list(rows, { query: { ...initialQuery, term: 'zzz' } });
  assertTranslated(none, ['佐藤', '山田']);
  assert.match(none, /No matching tasks\..*Clear filters/);
});

test('どの理由も両方の言語で示し、印と「PR 方式」の有無は言語で変えない', () => {
  for (const group of ['attention', 'active'] as const) {
    for (const code of codes) {
      const shown = row('a', { state: 'published', pr_first: true, standing: standing(group, code) });
      const [ja, en] = languages.map((locale) =>
        inLanguage(locale, () => ({ ...guideOf(shown), method: showsPullMethod(shown) })),
      );
      assert.ok(en.status && en.next, code);
      assert.doesNotMatch(`${en.status}${en.next}`, japanese, code);
      assert.match(ja.status, japanese, code);
      assert.deepEqual([en.mark, en.method], [ja.mark, ja.method], code);
      // 案内が PR に触れていれば、同じことを印で重ねない。
      for (const { method, next, status } of [ja, en])
        assert.equal(method, !`${status}${next}`.includes('PR'), `${code}: ${status}`);
    }
  }
});

test('工程と更新後の PR、引き継ぎを止めた成果も、英語の文として示す', () => {
  setLanguage('en');
  const status = (patch: Partial<TaskRow>) => guideOf(row('a', patch)).status;
  const stages = ['respond', 'plan', 'replan', 'implement', 'verify', 'review', 'observe', 'decide'] as const;
  const working = stages.map((stage) => status({ stage }));
  assert.equal(new Set(working).size, stages.length);
  for (const shown of working) assert.doesNotMatch(shown, japanese);
  assert.equal(status({ stage: 'choose' }), 'Working on it');
  assert.equal(status({ state: 'queued' }), 'Waiting to start');
  assert.match(
    status({ state: 'published', pr_updated: true, standing: standing('attention', 'ci_failed') }),
    /^Updated PR\. CI is failing/,
  );
  const outputs: TaskRow['outputs'] = [{ ref: 'a@1', kind: 'research', withdrawn: true }];
  assert.match(status({ state: 'delivered', outputs }), / is ready\. Sharing is stopped$/);
});

test('絞り込み、区分、検索の結果は、言語を切り替えても同じになる', () => {
  const rows = [
    row('a', { created_by: me, updated: 3 }),
    row('b', { state: 'ready', updated: 2 }),
    row('c', { state: 'canceled', created_by: other, updated: 1 }),
  ];
  const queries = [
    initialQuery,
    { ...initialQuery, term: '在庫' },
    { ...initialQuery, term: 'Needs attention' },
    { ...initialQuery, term: '確認待ち' },
    { ...initialQuery, creator: 'mine' },
    { ...initialQuery, creator: 'none', sort: 'oldest' as const },
    { ...initialQuery, creator: creatorKey(other), filter: 'closed' as const },
  ];
  const found = () =>
    queries.map((query) => {
      const settled = settleQuery(query, rows, me);
      const visible = visibleRows(rows, settled, me);
      const values = creatorOptions(rows, me).map(({ value }) => value);
      return { settled, values, groups: groupRows(visible, settled) };
    });
  const [ja, en] = languages.map((locale) => inLanguage(locale, found));
  assert.deepEqual(en, ja);
  // 画面の文ではなく、依頼の内容だけを探す。
  assert.deepEqual(
    ja.map(({ groups }) => groups.flatMap((group) => group.rows).length),
    [3, 3, 0, 0, 1, 1, 1],
  );
});

test('題名、件数、接続の説明は、英語の語順と単複に合わせ、依頼の題名は変えない', () => {
  assert.equal(pageTitle('在庫の表示を直す'), '在庫の表示を直す · Sacty');
  assert.match(pageTitle(), /^Sacty · ソフトウェア/);
  setLanguage('en');
  assert.equal(pageTitle('在庫の表示を直す'), '在庫の表示を直す · Sacty');
  assert.equal(pageTitle(), 'Sacty · Software factory');
  assert.deepEqual(
    [shownNote(0), shownNote(1), shownNote(2)],
    ['Showing 0 tasks', 'Showing 1 task', 'Showing 2 tasks'],
  );
  assert.equal(rangeNote(3, null), 'All tasks are loaded (3).');
  assert.match(rangeNote(500, 0), /^Counts and search cover only the 500 tasks updated since .+\.$/);
  // 読み込みが途中なら、「ない」と言い切らない。
  assert.match(emptyNote(initialQuery, 'attention', true), /^No tasks need attention\. /);
  assert.match(emptyNote(initialQuery, 'closed', false), /“Closed” among those loaded so far\.$/);
  assert.equal(connectionSummary(me), 'Signed in as 佐藤.');
  const shared: Creator = { id: 'shared-token', name: '共有トークン', source: 'service' };
  assert.match(connectionSummary(shared), /does not identify who you are/);
});

test('英語の日時は月を名前で書き、真夜中を 24 時と書かない', () => {
  setLanguage('en');
  const time = (hour: number) => new Date(2025, 2, 4, hour, 5).getTime();
  assert.match(stamp(time(9)), /^Mar 4\b.*\b09:05$/);
  assert.match(stamp(time(0)), /\b00:05$/);
  assert.match(fullStamp(time(9)), /^Mar 4, 2025\b.*\b09:05$/);
  assert.equal(relativeTime(10_000, 0), 'just now');
  assert.equal(relativeTime(0, 3 * 3_600_000), '3 hr ago');
  assert.equal(relativeTime(time(9), new Date(2025, 5, 1).getTime()), 'Mar 4');
  assert.equal(relativeTime(time(9), new Date(2026, 5, 1).getTime()), 'Mar 4, 2025');
});

function fakeApi(routes: Record<string, () => unknown>) {
  const calls: string[] = [];
  async function get<T>(path: string): Promise<T> {
    calls.push(path);
    const reply = routes[path];
    if (!reply) throw new ApiError(404, '見つかりません');
    return (await reply()) as T;
  }
  const api: Api = { get, post: (path) => get(path), text: (path) => get(path) };
  return { api, calls, routes };
}

const detail = { task: { id: 'a', revision: 1, input: { title: '在庫の表示を直す' } } } as unknown as Detail;

function setup(routes: Record<string, () => unknown>, initial: string | null = null) {
  const fake = fakeApi({
    '/api/catalog': () => ({ concurrency: 2 }),
    '/api/me': () => me,
    '/api/tasks': () => [row('a')],
    '/api/tasks/a': () => detail,
    ...routes,
  });
  const denied: (Text | string)[] = [];
  const store = createConsoleStore({
    api: fake.api,
    login: null,
    initial,
    onDenied: (_message, reason) => denied.push(reason),
    onIdentityChange: () => {},
  });
  store.start();
  return { ...fake, store, denied };
}

test('言語を切り替えても通信せず、開いた依頼と一覧を残し、失敗の案内だけを読み替える', async () => {
  const { store, calls, routes } = setup({}, 'a');
  await store.sync(true);
  const lost = text('読み込めませんでした。', 'Could not load.');
  routes['/api/tasks'] = () => Promise.reject(new ApiError(0, lost));
  await store.sync();

  const before = store.getState();
  assert.deepEqual([before.connection, before.notice], ['offline', lost.ja]);
  const asked = calls.length;
  let changes = 0;
  store.subscribe(() => {
    changes += 1;
  });

  setLanguage('en');
  const after = store.getState();
  assert.equal(after.notice, lost.en);
  assert.deepEqual({ ...after, notice: '' }, { ...before, notice: '' });
  assert.equal(after.rows, before.rows);
  assert.equal(after.detail, before.detail);
  // 描画のたびに違う参照を返すと、画面が描き直しを繰り返す。
  assert.equal(store.getState(), after);
  assert.deepEqual([calls.length, changes], [asked, 0]);

  // 同じ失敗が続く間は、対訳を作り直しても通知しない。
  routes['/api/tasks'] = () => Promise.reject(new ApiError(0, text(lost.ja, lost.en)));
  await store.sync();
  assert.equal(changes, 0);

  // サーバーが返した文は、どちらの言語でもそのまま示す。
  routes['/api/tasks'] = () => Promise.reject(new ApiError(503, '保存先を使えません'));
  await store.sync();
  assert.equal(store.getState().notice, '保存先を使えません');
});

test('古い依頼を読み込んだ結果も、切り替えた言語で示す', async () => {
  const page = Array.from({ length: listLimit }, (_, index) => row(`t${index}`, { updated: 9_000 - index }));
  const last = page[page.length - 1];
  const { store } = setup({
    '/api/tasks': () => page,
    [olderPath({ updated: last.updated, id: last.id })]: () => ({ rows: [row('old', { updated: 1 })] }),
  });
  await store.sync(true);
  await store.loadOlder();
  assert.equal(store.getState().older.message, 'さらに 1 件を読み込みました。');
  setLanguage('en');
  assert.deepEqual(store.getState().older, { loading: false, message: 'Loaded 1 more.' });
});

test('接続を終える理由は対訳のまま渡し、知らせた後の切り替えにも追従できる', async () => {
  const expired = text('有効期限が切れています。', 'Your sign-in has expired.');
  const refuse = () => Promise.reject(new ApiError(401, expired));

  const told: unknown[] = [];
  const guarded = guardApi(fakeApi({ '/api/a': refuse }).api, (...given) => told.push(given));
  await assert.rejects(guarded.post('/api/a', {}), { status: 401 });
  assert.deepEqual(told, [[expired.ja, expired]]);

  const { store, denied } = setup({ '/api/tasks': refuse });
  await store.sync(true);
  assert.deepEqual(denied, [expired]);
  assert.deepEqual(await findAccess('', true, refuse), { type: 'lock', message: expired });

  assert.equal(reasonOf(new ApiError(401, '利用者を確認できません')), '利用者を確認できません');
  const unreachable = reasonOf(new TypeError('fetch failed'));
  assert.ok(typeof unreachable !== 'string');
  assert.doesNotMatch(unreachable.en, japanese);
});
