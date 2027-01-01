import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { creatorLabel, issueAuthorLabel, operatorLabel } from '../src/features/detail/model';
import {
  conditionNote,
  connectionSummary,
  creatorKey,
  creatorOptions,
  creatorTitle,
  initialQuery,
  settleQuery,
  visibleRows,
} from '../src/features/shell/model';
import { TaskList } from '../src/features/shell/task-list';
import { setLanguage } from '../src/lib/locale';
import { searchNames, shownName } from '../src/lib/people';
import type { Creator, TaskRow } from '../src/lib/types';

afterEach(() => setLanguage('ja'));

const local: Creator = { id: 'local', name: 'ローカル利用者', source: 'local' };
const shared: Creator = { id: 'shared-token', name: '共有トークン', source: 'service' };
const other: Creator = { id: '0123456789abcdef', name: '山田', source: 'oidc' };

function row(id: string, created_by?: Creator): TaskRow {
  return {
    id,
    title: '在庫の表示を直す',
    project: 'stock',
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
    created_by,
  };
}

function list(rows: TaskRow[], me: Creator | null): string {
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
      now: 0,
      searchRef: null,
      onQuery: nothing,
      onOpen: nothing,
      onRefresh: nothing,
      onOlder: nothing,
      onCancelOlder: nothing,
    }),
  );
}

test('Sacty が付けた既定の名前だけを英語にし、似た記録や人が決めた名前は変えない', () => {
  const kept: Creator[] = [
    other,
    { ...local, name: '倉庫の端末' },
    { ...local, name: shared.name },
    { ...local, id: 'local-2' },
    { ...local, source: 'oidc' },
    { ...local, source: 'github' },
    { ...shared, name: '倉庫の共有トークン' },
    { ...shared, name: local.name },
    { ...shared, id: 'shared-token-2' },
    { ...shared, source: 'oidc' },
    { ...other, name: shared.name },
  ];
  assert.deepEqual([local, shared].map(shownName), ['ローカル利用者', '共有トークン']);
  setLanguage('en');
  assert.deepEqual([local, shared].map(shownName), ['Local user', 'Shared token']);
  for (const creator of kept) {
    assert.equal(shownName(creator), creator.name);
    assert.deepEqual(searchNames(creator), [creator.name]);
  }
  // 記録された値は書き換えない。
  assert.deepEqual(local, { id: 'local', name: 'ローカル利用者', source: 'local' });
  assert.deepEqual(shared, { id: 'shared-token', name: '共有トークン', source: 'service' });
});

test('共有トークンも画面で同じ英語の名前にし、「自分」とは示さない', () => {
  const rows = [row('a', shared), row('b', { ...other, name: shared.name })];
  setLanguage('en');
  const html = list([rows[0]], shared);
  assert.match(html, /Created by Shared token/);
  assert.doesNotMatch(html, /共有トークン|\(me\)|value="mine"/);
  // 同じ名前でログインした人は、記録された名前のまま見分けられる。
  assert.deepEqual(
    creatorOptions(rows, shared)
      .map(({ label }) => label)
      .sort(),
    ['Everyone', 'Shared token', '共有トークン'],
  );
  assert.equal(creatorTitle(shared), 'Created by Shared token');
  assert.equal(creatorLabel(shared), 'Created by Shared token');
  assert.equal(operatorLabel({ by: shared }), 'Done by Shared token');
  const found = (term: string) => visibleRows(rows, { ...initialQuery, term }, null).map(({ id }) => id);
  assert.deepEqual(found('shared TOKEN'), ['a']);
  assert.deepEqual(found('共有トークン').sort(), ['a', 'b']);
});

test('一覧、作成者の絞り込み、接続の説明、詳細で、同じ英語の名前を示す', () => {
  const rows = [row('a', local), row('b', other)];
  const key = creatorKey(local);
  setLanguage('en');
  const mine = list(rows, local);
  assert.match(mine, /title="Created by Local user".*Created by Local user \(me\)/);
  assert.match(mine, /<option value="mine">Me \(Local user\)<\/option>/);
  assert.doesNotMatch(mine, /ローカル利用者/);
  const options = creatorOptions(rows, other);
  assert.equal(options.find(({ value }) => value === key)?.label, 'Local user');
  assert.equal(conditionNote({ ...initialQuery, creator: key }, options), 'Creator: Local user');
  assert.equal(creatorTitle(local), 'Created by Local user');
  assert.equal(connectionSummary(local), 'Connected as Local user.');
  assert.equal(creatorLabel(local), 'Created by Local user');
  assert.equal(operatorLabel({ by: local }), 'Done by Local user');
  // Issue の著者は取り込んだデータなので、同じ名前でも訳さない。
  const author = { id: '7', name: local.name, source: 'github' };
  assert.equal(issueAuthorLabel({ created_by: local, issue_author: author }), 'Issue by ローカル利用者');
});

test('英語の表示名が実名と重なれば、識別子を添えて区別する', () => {
  const rows = [row('a', local), row('b', { ...other, name: 'Local user' })];
  const labels = () =>
    creatorOptions(rows, null)
      .map(({ label }) => label)
      .sort();
  assert.deepEqual(labels(), ['Local user', 'ローカル利用者', '全員'].sort());
  setLanguage('en');
  assert.deepEqual(labels(), ['Everyone', 'Local user (01234567)', 'Local user (local)']);
});

test('表示名でも記録された名前でも検索でき、選んだ条件とキーは言語で変わらない', () => {
  const rows = [row('a', local), row('b', other), row('c')];
  const found = (term: string) => visibleRows(rows, { ...initialQuery, term }, null).map(({ id }) => id);
  const query = { ...initialQuery, creator: creatorKey(local) };
  const settled = () => ({
    query: settleQuery(query, rows, null),
    values: creatorOptions(rows, null).map(({ value }) => value),
    rows: visibleRows(rows, query, null),
  });
  const before = settled();
  assert.deepEqual(found('ローカル利用者'), ['a']);
  // 日本語の画面に出ていない名前では、探した理由が分からない依頼を出さない。
  assert.deepEqual(found('local user'), []);
  setLanguage('en');
  assert.deepEqual(found('ローカル利用者'), ['a']);
  assert.deepEqual(found('local USER'), ['a']);
  assert.deepEqual(found('山田'), ['b']);
  assert.deepEqual(settled(), before);
});
